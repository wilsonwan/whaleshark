package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.os.Looper
import androidx.activity.compose.setContent
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.machines.Machines
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.setup.Outcome
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

class ScriptedApp : WhalesharkApp() {
    fun restartWith(previous: ScriptedApp) {
        attachBaseContext(previous.baseContext)
        sessions = previous.sessions
        onCreate()
    }

    var watchWall: Long? = null
    var watchStarts = 0
    var elapsed = 0L
    var refuse = false

    override fun createWatch(scope: kotlinx.coroutines.CoroutineScope) =
        WatchOwner(
            this,
            scope,
            { engine.connections },
            { elapsed },
            { watchWall ?: System.currentTimeMillis() },
        ) {
            watchStarts++
            if (refuse) throw android.app.ForegroundServiceStartNotAllowedException("test")
        }

    internal val panels = mutableMapOf<String, ServerPanel>()

    override fun createServerPanel(
        connection: MachineConnection,
        setup: io.github.wilsonwan.whaleshark.setup.MachineSetup,
    ) = panels[connection.entry.id] ?: super.createServerPanel(connection, setup)

    internal val conversationWorker by lazy { StandardTestDispatcher() }

    internal var sessions: ((MachineConnection, MutableStateFlow<String?>) -> MachineSessions)? =
        null

    override fun createSessions(connection: MachineConnection, project: MutableStateFlow<String?>) =
        sessions?.invoke(connection, project) ?: super.createSessions(connection, project)

    val storageThreads = CopyOnWriteArrayList<Thread>()
    @Volatile var handshake: CompletableDeferred<Unit>? = null

    @Volatile var pauseStorage: (() -> Unit)? = null

    override fun getNoBackupFilesDir(): File {
        pauseStorage?.invoke()
        storageThreads.add(Thread.currentThread())
        return super.getNoBackupFilesDir()
    }

    var discards = 0
    val offered = HostKey("ssh-ed25519", PhoneKey(ByteArray(32) { 1 }).blob)
    val received = CompletableDeferred<String?>()
    lateinit var engine: Machines

    override fun createMachines(prompts: PromptQueue): Machines {
        val sealer =
            object : KeySealer {
                override fun seal(plain: ByteArray): ByteArray {
                    check(Looper.myLooper() != Looper.getMainLooper())
                    return plain.copyOf()
                }

                override fun open(sealed: ByteArray) = seal(sealed)

                override fun discard() {
                    check(Looper.myLooper() != Looper.getMainLooper())
                    discards++
                }
            }
        val remote =
            object : SshConnection {
                override suspend fun signIn(user: String, handler: SignInHandler): SignInResult {
                    return try {
                        received.complete(handler.password())
                        SignInResult.Rejected
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        SignInResult.Failed(e)
                    }
                }

                override suspend fun run(command: String): SshCommand? = null

                override fun abort() = Unit

                override suspend fun close() = Unit
            }
        val client = SshClient { _, _, trusts ->
            handshake?.await()
            if (trusts(offered)) SshConnectResult.Connected(remote)
            else SshConnectResult.HostKeyRefused
        }
        engine = Machines(this, prompts, sealer, client)
        return engine
    }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = ScriptedApp::class, qualifiers = "w400dp-h900dp")
abstract class ShellFixture(private val setupShown: Boolean = true) {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    internal val app
        get() = compose.activity.application as ScriptedApp

    internal val shell
        get() = app.shell

    internal fun tag(name: String) = compose.onNodeWithTag(name)

    internal fun tap(name: String) {
        tag(name).performClick()
    }

    internal fun awaitTag(name: String) {
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Before
    fun loaded() {
        awaitTag("add")
        compose.waitUntil(10000) { app.watch.settingsLoaded }
        if (setupShown) compose.runOnIdle { app.watch.updateSetup { copy(shown = true) } }
    }

    internal fun assertControls() {
        val controls = compose.onAllNodes(hasClickAction())
        assertTrue(controls.fetchSemanticsNodes().isNotEmpty())
        for ((index, node) in controls.fetchSemanticsNodes().withIndex()) {
            val config = node.config
            assertFalse(config.getOrNull(SemanticsProperties.TestTag).isNullOrEmpty())
            assertTrue(
                !config.getOrNull(SemanticsProperties.Text).isNullOrEmpty() ||
                    !config.getOrNull(SemanticsProperties.ContentDescription).isNullOrEmpty()
            )
            controls[index].assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        }
    }

    internal fun openSavedMachine(): MachineEntry {
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        val current = shell
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        runBlocking { current.load() }
        awaitTag("open-m")
        return entry
    }

    internal fun TestScope.supply(fake: FakeMachine) {
        app.sessions = { connection, project ->
            MachineSessions(
                fake,
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        }
    }

    internal suspend fun TestScope.openList(count: Int = 2): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project()) + (1..count).map { FakeMachine.session("s$it") },
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        tap("open-m")
        awaitTag("session-s1")
        return fake
    }

    internal fun FakeMachine.timelineCalls() =
        calls
            .filter { it.method.startsWith("timeline.") }
            .map {
                it.method + " " + it.params.jsonObject.getValue("session").jsonPrimitive.content
            }
}

class ShellTest : ShellFixture() {
    private fun addManual() {
        tap("add")
        tag("save").assertIsNotEnabled()
        tag("name").performTextInput("studio")
        tag("user").performTextInput("sam")
        tag("host0").performTextInput("work.example")
        tag("save").assertIsEnabled().performScrollTo().performClick()
        awaitTag("trust")
    }

    @Test
    fun storageOpensOffMain() {
        assertTrue(app.storageThreads.isNotEmpty())
        assertFalse(app.storageThreads.contains(Looper.getMainLooper().thread))
    }

    @Test
    fun writesMachinesOffMain() {
        app.storageThreads.clear()
        addManual()
        assertTrue(app.storageThreads.isNotEmpty())
        assertFalse(app.storageThreads.contains(Looper.getMainLooper().thread))
        tap("cancel")
    }

    @Test
    fun rotateWhileAddingAPairedMachine() {
        tap("add")
        tag("paste").performTextReplacement(EXAMPLE.replace("192.168.1.20", "work.example"))
        val started = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val application = app
        application.pauseStorage = {
            started.countDown()
            check(resume.await(30, TimeUnit.SECONDS))
        }
        try {
            tag("save").performScrollTo().performClick()
            compose.waitUntil(10000) { started.count == 0L }
            compose.activityRule.scenario.recreate()
            awaitTag("save")
            tag("save").assertIsNotEnabled()
        } finally {
            application.pauseStorage = null
            resume.countDown()
        }
        awaitTag("answer")
        tap("cancel")
        awaitTag("machine")
        tag("save").assertDoesNotExist()
        val entry = shell.machines.value!!.single().entry
        assertEquals(2, runBlocking { shell.pins(entry) }.size)
    }

    @Test
    fun connectOnlyAppearsWhenTheMachineNeedsSomeone() {
        val gate = CompletableDeferred<Unit>()
        app.handshake = gate
        openSavedMachine()
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("Connecting…").fetchSemanticsNodes().isNotEmpty()
        }
        tag("connect-m").assertDoesNotExist()
        gate.complete(Unit)
        awaitTag("connect-m")
        compose.onNodeWithText("Needs you · unknown host key").assertExists()
    }

    @Test
    fun settingsAsksAboutAKeyTrustedAfterOpening() {
        val entry = openSavedMachine()
        awaitTag("connect-m")
        val gate = CompletableDeferred<Unit>()
        app.handshake = gate
        tap("connect-m")
        tap("open-m")
        tap("menu-office")
        tap("menu-Machine settings")
        compose.waitUntil(10000) {
            compose
                .onAllNodes(hasTestTag("save") and isEnabled())
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        gate.complete(Unit)
        awaitTag("trust")
        tap("trust")
        awaitTag("answer")
        tap("cancel")
        tag("host0").performTextReplacement("new.example")
        tag("save").performScrollTo().performClick()
        awaitTag("confirm")
        compose
            .onNodeWithText("Forget the host key of work.example?", substring = true)
            .assertExists()
        tap("cancel")
        assertEquals(app.offered, runBlocking { shell.pins(entry) }[entry.addresses.first()])
        assertEquals(entry, shell.machines.value!!.single().entry)
        tag("save").performScrollTo().performClick()
        awaitTag("confirm")
        tap("confirm")
        awaitTag("machine")
        assertTrue(runBlocking { shell.pins(entry) }.isEmpty())
        assertEquals("new.example", shell.machines.value!!.single().entry.addresses.single().host)
    }

    @Test
    fun pairingChecksTheEditedUser() {
        openSavedMachine()
        tap("add")
        val code =
            EXAMPLE.replace("100.101.102.103", "WORK.EXAMPLE").replace("user sam", "user joe")
        tag("paste").performTextReplacement(code)
        tag("save").assertIsEnabled()
        tag("user").performTextReplacement("sam")
        tag("save").assertIsNotEnabled()
        compose.onNodeWithText("This machine is already saved as office.").assertExists()
        tag("user").performTextReplacement("joe")
        tag("open-saved").assertDoesNotExist()
        tag("save").assertIsEnabled()
        tag("user").performTextReplacement("sam")
        tap("open-saved")
        awaitTag("machine")
        assertEquals(1, shell.machines.value!!.size)
    }

    @Test
    fun pairedSaveChecksTheLatestEntries() {
        val code = parsePairing(EXAMPLE.replace("100.101.102.103", "WORK.EXAMPLE"))
        val original = openSavedMachine()
        shell.add(code.form, code.pins)
        compose.waitUntil(10000) { shell.addState.value != AddState.Saving }
        assertEquals(SAVE_FAILED, shell.message.value)
        assertEquals(AddState.Idle, shell.addState.value)
        assertEquals(original, shell.machines.value!!.single().entry)
    }

    @Test
    fun echoControlsTheDisplayedAnswer() {
        val queue = shell.prompts
        for (echo in listOf(true, false)) {
            val prompt =
                Prompt.Answer(SignInQuestion("work", "Code", echo, null), CompletableDeferred())
            queue.pending.value = listOf(prompt)
            awaitTag("answer")
            val value = UUID.randomUUID().toString()
            tag("answer").performTextInput(value)
            val layouts = mutableListOf<TextLayoutResult>()
            tag("answer").performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(layouts))
            }
            val shown = layouts.single().layoutInput.text.text
            assertEquals(value.length, shown.length)
            assertEquals(echo, shown == value)
            if (!echo) assertEquals(1, shown.toSet().size)
            tap("cancel")
            queue.dismiss(prompt)
        }
    }

    @Test
    fun browserOnlyAcceptsACompleteTailscaleLink() {
        for (link in
            listOf(
                "https://example.com",
                "http://login.tailscale.com/a",
                "https://login.tailscale.com.example.com/a",
                "https://login.tailscale.com/a trailing",
                "https://login.tailscale.com/" + "x".repeat(512),
            )) {
            shell.prompts.notice(SignInNotice("office", "Sign in", link))
            awaitTag("close")
            tag("browser").assertDoesNotExist()
            tap("close")
        }
        assertNull(shadowOf(app).nextStartedActivity)
    }

    @Test
    fun trustAndAnswer() {
        assertControls()
        addManual()
        assertControls()
        compose.onNodeWithText(app.offered.fingerprint, substring = true).assertExists()
        tap("trust")
        awaitTag("answer")
        val entry = shell.machines.value!!.single().entry
        assertEquals(app.offered, runBlocking { shell.pins(entry) }.values.single())
        val answer = UUID.randomUUID().toString()
        tag("answer").performTextInput(answer)
        assertTrue(tag("answer").fetchSemanticsNode().config.contains(SemanticsProperties.Password))
        compose.activityRule.scenario.recreate()
        awaitTag("answer")
        tag("answer").assertTextEquals("Answer", "")
        tag("answer").performTextInput("é".repeat(2049))
        tag("continue").assertIsNotEnabled()
        tag("answer").performTextReplacement(answer)
        tap("continue")
        compose.waitUntil(10000) {
            app.received.isCompleted && shell.prompts.pending.value.isEmpty()
        }
        assertTrue(runBlocking { app.received.await() } == answer)
        assertTrue(
            app.noBackupFilesDir.walk().filter { it.isFile }.none { it.readText().contains(answer) }
        )
    }

    @Test
    fun cancelReturnsToNeedsYou() {
        addManual()
        tap("cancel")
        compose.waitUntil(10000) {
            shell.machines.value!!.single().connection!!.state.value is MachineState.NeedsPerson
        }
        tag("machines").assertDoesNotExist()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        awaitTag("machines")
        val entry = shell.machines.value!!.single().entry
        assertTrue(runBlocking { shell.pins(entry) }.isEmpty())
        tap("connect-${entry.id}")
        awaitTag("trust")
        tap("cancel")
    }

    @Test
    fun pasteAndEditSurviveRecreation() {
        tap("add")
        tag("paste").performTextReplacement(EXAMPLE.replace("192.168.1.20", "work.example"))
        tag("name").performTextReplacement("Office")
        compose.activityRule.scenario.recreate()
        awaitTag("save")
        tag("name").assertTextContains("Office")
        assertFalse(app.noBackupFilesDir.resolve("known-hosts.json").exists())
        tag("save").performScrollTo().performClick()
        awaitTag("answer")
        tap("cancel")
        val entry = shell.machines.value!!.single().entry
        assertEquals(2, runBlocking { shell.pins(entry) }.size)
        tap("menu-Office")
        tap("menu-Machine settings")
        awaitTag("forget0")
        tap("forget0")
        assertEquals(2, runBlocking { shell.pins(entry) }.size)
        tap("confirm")
        compose.waitUntil(10000) { runBlocking { shell.pins(entry) }.size == 1 }
        tag("remove").performScrollTo().performClick()
        tap("confirm")
        compose.waitUntil(10000) { shell.machines.value!!.isEmpty() }
        assertNull(app.engine.connections.get(entry.id))
        assertTrue(runBlocking { shell.pins(entry) }.isEmpty())
        assertEquals("[]", app.noBackupFilesDir.resolve("machines.json").readText())
    }

    @Test
    fun phoneKeyAndReplacement() {
        app.noBackupFilesDir.resolve("phone-key.sealed").writeBytes(byteArrayOf(1))
        tap("menu-Machines")
        tap("menu-Phone key")
        awaitTag("replace")
        tap("replace")
        assertEquals(0, app.discards)
        tap("confirm")
        awaitTag("qr")
        assertEquals(1, app.discards)
        val keys = shell.keys
        val key = runBlocking(Dispatchers.IO) { keys.getOrMake() }
        compose.onNodeWithText(key.fingerprint).assertExists()
        tag("public-key").assertTextEquals(key.openSshLine)
        tap("copy")
        val clip = app.getSystemService(ClipboardManager::class.java).primaryClip!!
        assertEquals(key.openSshLine, clip.getItemAt(0).text)
        assertFalse(clip.description.extras!!.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true))
        tap("share")
        assertEquals(Intent.ACTION_CHOOSER, shadowOf(app).nextStartedActivity.action)
    }

    @Test
    fun noticesOnlyLaunchSuppliedLinks() {
        val link = "https://login.tailscale.com/a"
        shell.prompts.notice(SignInNotice("a", link, null))
        awaitTag("close")
        tag("browser").assertDoesNotExist()
        tap("close")
        shell.prompts.notice(SignInNotice("b", "Sign in", link))
        awaitTag("browser")
        tap("browser")
        assertEquals(link, shadowOf(app).nextStartedActivity.dataString)
        tag("close").assertExists()
        tap("close")
    }

    private fun refuse(permission: String) {
        val activity = compose.activity
        val request = shadowOf(activity).lastRequestedPermission
        assertEquals(listOf(permission), request.requestedPermissions.toList())
        compose.runOnUiThread {
            assertTrue(activity.activityResultRegistry.dispatchResult(request.requestCode, false))
        }
    }

    @Test
    fun cameraRefusalKeepsTheForm() {
        tap("add")
        tap("scan")
        refuse(Manifest.permission.CAMERA)
        tag("app-settings").assertExists()
        tag("name").performTextInput("studio")
        tag("paste").performTextReplacement(EXAMPLE)
        tag("save").assertIsEnabled()
    }

    @Test
    fun lanRefusalKeepsTailnetConnectionAndBothPins() {
        tap("add")
        tag("paste").performTextReplacement(EXAMPLE)
        tag("save").performScrollTo().performClick()
        compose.waitUntil(10000) { shadowOf(compose.activity).lastRequestedPermission != null }
        refuse(Manifest.permission.ACCESS_LOCAL_NETWORK)
        awaitTag("answer")
        tap("cancel")
        compose.onNodeWithText(LAN_REFUSED).assertExists()
        val saved = shell.machines.value!!.single()
        assertEquals(2, saved.entry.addresses.size)
        assertEquals(2, runBlocking { shell.pins(saved.entry) }.size)
        assertEquals(listOf(saved.entry.addresses.first()), saved.connection!!.entry.addresses)
    }

    @Test
    fun backgroundDoesNotPromptAndEditsKeepOnlyRemainingPins() {
        val code = parsePairing(EXAMPLE.replace("192.168.1.20", "work.example"))
        val entry = code.form.entry("m")
        val file = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
        file.write(listOf(entry), entry, code.pins)
        val current = shell
        runBlocking { current.load() }
        val connection = current.machines.value!!.single().connection!!
        compose.waitUntil(10000) { connection.state.value is MachineState.NeedsPerson }
        assertTrue(current.prompts.pending.value.isEmpty())
        tap("open-m")
        tap("menu-studio")
        tap("menu-Machine settings")
        awaitTag("forget0")
        tag("remove0").performScrollTo().performClick()
        tag("save").performScrollTo().performClick()
        awaitTag("confirm")
        assertEquals(2, runBlocking { current.pins(entry) }.size)
        tap("confirm")
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag("machine").fetchSemanticsNodes().isNotEmpty() ||
                compose
                    .onAllNodesWithText("Could not save", substring = true)
                    .fetchSemanticsNodes()
                    .isNotEmpty()
        }
        tag("machine").assertExists()
        assertEquals(1, current.machines.value!!.single().entry.addresses.size)
        assertEquals("m", file.read().entries.single().id)
        assertEquals(
            listOf(entry.addresses.last()),
            runBlocking { current.pins(entry) }.keys.toList(),
        )
    }

    @Test
    fun widthChangesKeepTheMachine() {
        addManual()
        tap("cancel")
        tag("machines").assertDoesNotExist()
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("machine")
        tag("machines").assertIsDisplayed()
        RuntimeEnvironment.setQualifiers("w400dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("machine")
        tag("machines").assertDoesNotExist()
    }

    @Test
    fun sessionPaneTracksDirectoryTimeAndState() {
        val state = mutableStateOf<MachineState>(connected)
        val directory = mutableStateOf(snapshot("server" to EntityData.Machine("Workbench")))
        var now = 60000L
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    SessionPane(
                        "saved",
                        state.value,
                        directory.value,
                        {},
                        {},
                        {},
                        rememberLazyListState(),
                        null,
                        {},
                        null,
                        {},
                    ) {
                        now
                    }
                }
            }
        }
        compose.onNodeWithText("Add a project on Workbench to start a session.").assertIsDisplayed()
        compose.runOnIdle {
            directory.value =
                snapshot(
                    "server" to EntityData.Machine("Workbench"),
                    "s" to session(SessionState.DONE, title = "Test"),
                    "project" to EntityData.Project("app", "path", null),
                )
        }
        compose
            .onNodeWithContentDescription("\u2068Test\u2069, app, agent, Done")
            .assertIsDisplayed()
        compose.onNodeWithText("1m", useUnmergedTree = true).assertExists()
        now += 60000L
        compose.mainClock.advanceTimeBy(60000)
        compose.onNodeWithText("2m", useUnmergedTree = true).assertExists()
        compose.runOnIdle {
            directory.value =
                snapshot(
                    "server" to EntityData.Machine("Workbench"),
                    "s" to
                        session(SessionState.DONE, title = "Test").copy(snoozedUntil = now + 1000),
                    "project" to EntityData.Project("app", "path", null),
                )
        }
        compose.onNodeWithText("Snoozed").assertExists()
        now += 1000
        compose.mainClock.advanceTimeBy(1000)
        compose.onNodeWithText("Snoozed").assertDoesNotExist()
        now -= 1000
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.onNodeWithText("Snoozed").assertExists()
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.waitForIdle()
        now += 1000
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.onNodeWithText("Snoozed").assertDoesNotExist()
        compose.onNodeWithText("Sessions").assertExists()
        compose.runOnIdle { state.value = MachineState.Reconnecting(0, "offline") }
        compose.onNodeWithText("Not up to date · Reconnecting in 0 s · offline").assertExists()
        compose.onNodeWithContentDescription("\u2068Test\u2069, app, agent, Done").assertExists()
        compose.runOnIdle { state.value = MachineState.Incompatible(connected.app, 2) }
        compose
            .onNodeWithText(
                "The server on saved speaks protocol 2, and this app speaks protocol 1."
            )
            .assertExists()
        compose.onNodeWithText("Server version 1.2.3").assertExists()
    }

    @Test
    fun damagedFileAndSortedEntries() {
        val current = shell
        val file = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
        app.noBackupFilesDir.resolve("machines.json").writeText("broken")
        runBlocking { current.load() }
        compose.onNodeWithText(DAMAGED).assertIsDisplayed()
        tap("dismiss")
        val a = MachineEntry("a", "alpha", "u", listOf(Address("a", 22)))
        val b = a.copy(id = "b", name = "Beta")
        file.write(listOf(b, a))
        runBlocking { current.load() }
        awaitTag("connect-a")
        assertTrue(
            tag("open-a").getUnclippedBoundsInRoot().top <
                tag("open-b").getUnclippedBoundsInRoot().top
        )
        assertTrue(current.prompts.pending.value.isEmpty())
        assertControls()
    }

    private fun layout(wide: Boolean) {
        addManual()
        tap("cancel")
        compose.activityRule.scenario.recreate()
        awaitTag("machine")
        if (wide) tag("machines").assertIsDisplayed() else tag("machines").assertDoesNotExist()
    }

    @Test @Config(qualifiers = "w599dp-h900dp") fun narrow() = layout(false)

    @Test @Config(qualifiers = "w600dp-h900dp") fun medium() = layout(true)

    @Test @Config(qualifiers = "w840dp-h900dp") fun expanded() = layout(true)

    private fun narrowSession() = runTest {
        val fake = openList(2000)
        tag("sessions").performScrollToKey("s800")
        val row = tag("session-s800")
        val before = row.getUnclippedBoundsInRoot().top
        row.assertContentDescriptionEquals("\u2068New session\u2069, Demo, fake, Idle")
            .assertHasClickAction()
            .performClick()
        tag("conversation").assertIsDisplayed()
        tag("machine").assertDoesNotExist()
        assertControls()
        testScheduler.runCurrent()
        assertEquals(listOf("timeline.subscribe s800"), fake.timelineCalls())
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        row.assertIsDisplayed()
        assertEquals(before, row.getUnclippedBoundsInRoot().top)
        testScheduler.runCurrent()
        assertEquals(
            listOf("timeline.subscribe s800", "timeline.unsubscribe s800"),
            fake.timelineCalls(),
        )
    }

    @Test fun sessionAt400() = narrowSession()

    @Test @Config(qualifiers = "w599dp-h900dp") fun sessionAt599() = narrowSession()

    private fun wideSession() = runTest {
        val fake = openList()
        tag("machines").assertIsDisplayed()
        tap("session-s1")
        tag("machines").assertDoesNotExist()
        tag("session-s1")
            .assertIsSelected()
            .assertHasClickAction()
            .assertContentDescriptionEquals("\u2068New session\u2069, Demo, fake, Idle")
        tag("session-s2").assertIsNotSelected()
        assertTrue(
            tag("machine").getUnclippedBoundsInRoot().right <=
                tag("conversation").getUnclippedBoundsInRoot().left
        )
        assertControls()
        testScheduler.runCurrent()
        tap("session-s2")
        tag("session-s2").assertIsSelected()
        testScheduler.runCurrent()
        tap("back")
        tag("machines").assertIsDisplayed()
        tag("machine").assertIsDisplayed()
        tag("conversation").assertDoesNotExist()
        testScheduler.runCurrent()
        assertEquals(
            listOf(
                "timeline.subscribe s1",
                "timeline.unsubscribe s1",
                "timeline.subscribe s2",
                "timeline.unsubscribe s2",
            ),
            fake.timelineCalls(),
        )
    }

    @Test @Config(qualifiers = "w600dp-h900dp") fun sessionAt600() = wideSession()

    @Test @Config(qualifiers = "w840dp-h900dp") fun sessionAt840() = wideSession()

    @Test
    fun sessionSurvivesRotationAndWidthChanges() = runTest {
        val fake = openList()
        tap("session-s1")
        tag("conversation").assertIsDisplayed()
        testScheduler.runCurrent()
        for (width in listOf(400, 600, 840, 599)) {
            RuntimeEnvironment.setQualifiers("w${width}dp-h900dp")
            compose.activityRule.scenario.recreate()
            awaitTag("conversation")
            if (width >= 600) tag("session-s1").assertIsSelected()
            else tag("machine").assertDoesNotExist()
            testScheduler.runCurrent()
            assertEquals(listOf("timeline.subscribe s1"), fake.timelineCalls())
        }
        tap("back")
        tag("machine").assertIsDisplayed()
        testScheduler.runCurrent()
        assertEquals(
            listOf("timeline.subscribe s1", "timeline.unsubscribe s1"),
            fake.timelineCalls(),
        )
    }

    @Test
    fun draftsAndBusyWritesSurviveRotationAndSessionChanges() = runTest {
        val fake = openList()
        tap("session-s1")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("message").performTextReplacement("one")
        tap("back")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tap("session-s2")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("message").performTextReplacement("two")
        tap("back")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tap("session-s1")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("message").assertTextContains("one")
        fun rotate() {
            compose.activityRule.scenario.recreate()
            awaitTag("message")
            testScheduler.runCurrent()
            tag("message").assertTextContains("one")
        }
        for (method in listOf("sessions.setMode", "sessions.send", "sessions.stop")) {
            val gate = fake.hold(method)
            fake.failNext(method, "internal", "try later")
            val button =
                when (method) {
                    "sessions.setMode" -> "permission-mode"
                    "sessions.send" -> "send"
                    else -> {
                        fake.play("s1", Turn.QUESTION)
                        testScheduler.runCurrent()
                        "stop"
                    }
                }
            tap(button)
            if (button == "permission-mode") tap("mode-auto")
            testScheduler.runCurrent()
            rotate()
            tag(button).assertIsNotEnabled()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(1, fake.params(method).size)
        }
        tag("written-0").performTextReplacement("half written")
        rotate()
        tag("written-0").assertTextContains("half written")
        compose
            .onNodeWithText("Question from the agent")
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
        val answer = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "internal", "echoed")
        tap("send-answer")
        testScheduler.runCurrent()
        rotate()
        tag("send-answer").assertIsNotEnabled()
        tag("dismiss-request").assertIsNotEnabled()
        tag("written-0").assertIsNotEnabled()
        fake.drop()
        testScheduler.runCurrent()
        compose
            .onNodeWithText("The connection was lost before the answer was confirmed.")
            .assertExists()
        fake.connect()
        answer.complete(Unit)
        testScheduler.runCurrent()
        tag("send-answer").assertIsEnabled()
        assertEquals(1, fake.params("sessions.answer").size)
        tap("send-answer")
        testScheduler.runCurrent()
        tag("request").assertDoesNotExist()
        assertEquals(2, fake.params("sessions.answer").size)
    }

    @Test
    fun rowMarksBackgroundWorkUntilTheHoldClears() = runTest {
        val fake = openList()
        fake.change(
            FakeMachine.session("s1").sessionData {
                put("state", "working")
                putJsonObject("hold") {
                    put("reason", "wait\u200b")
                    put("until", 1000)
                }
            }
        )
        testScheduler.runCurrent()
        tag("session-s1")
            .assertContentDescriptionEquals(
                "\u2068New session\u2069, Demo, Fake agent, Working, working in the background: waithidden character U+200B"
            )
        compose
            .onNodeWithText(
                "In the background: waithidden character U+200B",
                useUnmergedTree = true,
            )
            .assertExists()
        fake.change(FakeMachine.session("s1"))
        testScheduler.runCurrent()
        tag("session-s1")
            .assertContentDescriptionEquals("\u2068New session\u2069, Demo, Fake agent, Idle")
    }

    @Test
    fun sessionOfflineAndReset() = runTest {
        val fake = openList()
        tap("project")
        tag("project-p").assertTextEquals("Demo (2)")
        tag("all-projects").assertTextEquals("All projects (2)")
        assertControls()
        tap("project-p")
        fake.drop()
        compose.onNodeWithText("Not up to date · Not connected").assertIsDisplayed()
        tap("session-s2")
        compose.onNodeWithText("Not up to date").assertIsDisplayed()
        fake.restart()
        testScheduler.runCurrent()
        tag("conversation").assertIsDisplayed()
        compose.onNodeWithText("Not up to date").assertDoesNotExist()
        compose.onNodeWithText("Permission mode: Ask for everything").assertExists()
        assertEquals(listOf("timeline.subscribe s2"), fake.timelineCalls())
        tap("back")
        tag("project").assertTextEquals("Project: Demo (2)")
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun onlyThePanelAnnouncesTheOpenSessionsQuestion() = runTest {
        val fake = openList()
        tap("session-s1")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("session-s1").assertIsSelected()
        fake.play("s1", Turn.QUESTION)
        testScheduler.runCurrent()
        val polite =
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        compose.onNodeWithText("Question from the agent").assert(polite)
        compose.onAllNodes(polite).assertCountEquals(1)
        fake.play("s2", Turn.TRUST)
        testScheduler.runCurrent()
        compose.onNodeWithText("\u2068New session\u2069 needs you: Trust").assertIsDisplayed()
    }

    @Test
    fun sessionEntersNeedsYouOnce() = runTest {
        val fake = openList()
        fake.call(
            "sessions.send",
            buildJsonObject {
                put("session", "s2")
                put("text", "Go")
            },
        )
        testScheduler.runCurrent()
        tag("session-s2")
            .assertContentDescriptionEquals("\u2068New session\u2069, Demo, Fake agent, Working")
        fake.play("s2", Turn.QUESTION)
        val heading = compose.onNodeWithText("Needs you (1)")
        heading
            .assertIsDisplayed()
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        assertTrue(
            tag("session-s2").getUnclippedBoundsInRoot().top <
                tag("session-s1").getUnclippedBoundsInRoot().top
        )
        val notice = compose.onNodeWithText("\u2068New session\u2069 needs you: Question")
        notice.assertIsDisplayed()
        compose
            .onNode(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
            .assertExists()
        compose.mainClock.advanceTimeBy(6000)
        notice.assertDoesNotExist()
        fake.play("s1", Turn.REPLY)
        notice.assertDoesNotExist()
    }

    @Test
    fun setupFollowsThePermittedConnectionAcrossRotationReplacementAndRemoval() = runTest {
        openSavedMachine()
        val saved = shell.machines.value!!.single()
        val setup = checkNotNull(saved.setup)
        compose.activityRule.scenario.recreate()
        shell.refreshPermission()
        assertSame(setup, shell.machines.value!!.single().setup)
        val file = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
        suspend fun replace(host: String) {
            file.write(listOf(saved.entry.copy(addresses = listOf(Address(host, 22)))))
            shell.load()
        }
        replace("second.example")
        val replacement = checkNotNull(shell.machines.value!!.single().setup)
        assertNotSame(setup, replacement)
        assertEquals(Outcome.Cancelled, setup.probe())
        replace("192.168.1.3")
        assertNull(shell.machines.value!!.single().setup)
        assertEquals(Outcome.Cancelled, replacement.probe())
        replace("third.example")
        val third = checkNotNull(shell.machines.value!!.single().setup)
        file.write(emptyList())
        shell.load()
        assertEquals(Outcome.Cancelled, third.probe())
    }

    @Test
    fun sessionWaitsForTheReplacementDirectoryAndKeepsTheFilterUntilReset() = runTest {
        val first = openList()
        tap("project")
        tap("project-p")
        tap("session-s1")
        tag("conversation").assertIsDisplayed()
        testScheduler.runCurrent()
        val saved = shell.machines.value!!.single()
        shell.refreshPermission()
        assertSame(saved.sessions, shell.machines.value!!.single().sessions)
        val file = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
        suspend fun replace(host: String) {
            file.write(listOf(saved.entry.copy(addresses = listOf(Address(host, 22)))))
            shell.load()
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
        val second =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        supply(second)
        replace("second.example")
        assertEquals(
            listOf("timeline.subscribe s1", "timeline.unsubscribe s1"),
            first.timelineCalls(),
        )
        assertNotSame(saved.sessions, shell.machines.value!!.single().sessions)
        compose.activityRule.scenario.recreate()
        awaitTag("conversation")
        compose.onNodeWithText("This session is no longer on office.").assertDoesNotExist()
        assertEquals("p", shell.machines.value!!.single().project.value)
        second.connect()
        testScheduler.runCurrent()
        compose.onNodeWithText("New session").assertIsDisplayed()
        assertEquals(listOf("timeline.subscribe s1"), second.timelineCalls())
        val third = FakeMachine(backgroundScope, emptyList())
        supply(third)
        replace("third.example")
        third.connect()
        testScheduler.runCurrent()
        compose.onNodeWithText("This session is no longer on office.").assertIsDisplayed()
        assertTrue(third.timelineCalls().isEmpty())
        tap("back")
        tag("project").assertTextEquals("Project: All projects (0)")
        assertNull(shell.machines.value!!.single().project.value)
        replace("192.168.1.3")
        assertNull(shell.machines.value!!.single().sessions)
        compose.onNodeWithText("Needs you · local network permission").assertIsDisplayed()
    }

    @Test
    fun sessionFilterFollowsRenamesAndIsLocalToTheMachine() = runTest {
        fun project(name: String) = buildJsonObject {
            put("kind", "project")
            put("id", "empty")
            put("seq", 3)
            putJsonObject("data") {
                put("name", name)
                put("path", "/other")
            }
        }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), project("Demo")),
            )
        fake.connect()
        supply(fake)
        val office = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(listOf(office, office.copy(id = "n", name = "other")))
        shell.load()
        tap("open-m")
        tap("project")
        tag("project-empty").assertTextEquals("Demo (0)").performClick()
        compose.onNodeWithText("No sessions in Demo.").assertExists()
        tag("session-s").assertDoesNotExist()
        fake.change(project("Renamed"))
        tag("project").assertTextEquals("Project: Renamed (0)")
        tap("back")
        tap("open-n")
        tag("project").assertTextEquals("Project: All projects (1)")
        tap("back")
        tap("open-m")
        compose.onNodeWithText("No sessions in Renamed.").assertExists()
        tap("project")
        tap("all-projects")
        tag("session-s").assertIsDisplayed()
    }

    @Test
    fun sessionFolderShowsAndNamesEveryMarkButCopiesThePath() {
        val path = "/a/" + hiddenCharacters.joinToString("") + "/b"
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    ConversationDetails(
                        snapshot(
                            "project" to EntityData.Project("Demo", path, null),
                            "s" to session(SessionState.IDLE),
                        ),
                        "s",
                        "office",
                        true,
                        {},
                    )
                }
            }
        }
        for (character in hiddenCharacters) {
            val code = "U+%04X".format(character.code)
            compose
                .onNodeWithContentDescription("hidden character $code", useUnmergedTree = true)
                .assertExists()
            compose.onNodeWithText(code, useUnmergedTree = true).assertIsDisplayed()
        }
        tap("copy-folder")
        assertEquals(
            path,
            app.getSystemService(ClipboardManager::class.java).primaryClip!!.getItemAt(0).text,
        )
    }

    @Test
    fun sessionDetailsUseTheRowWordsAndDirectoryTimes() {
        val activity = compose.activity
        val data = mutableStateOf(session(SessionState.IDLE))
        val project = "P".repeat(100)
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    ConversationDetails(
                        snapshot(
                            "project" to EntityData.Project(project, "/demo", null),
                            "s" to data.value,
                        ),
                        "s",
                        "office",
                        true,
                        {},
                    )
                }
            }
        }
        compose.onNodeWithText("New session").assertIsDisplayed()
        compose.onNodeWithText("Permission mode:", substring = true).assertDoesNotExist()
        compose.onNodeWithText(project).assertIsDisplayed()
        val long = "😀".repeat(200)
        for (state in SessionState.entries) {
            compose.runOnIdle { data.value = session(state, title = long + "more") }
            compose.onNodeWithText(long).assertIsDisplayed()
            compose.onNodeWithText(data.value.status().words).assertIsDisplayed()
        }
        val date =
            DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM)
                .withZone(ZoneId.systemDefault())
        for ((id, label) in
            mapOf(
                "ask" to "Ask for everything",
                "accept-edits" to "Accept edits",
                "auto" to "Auto",
                "full-access" to "Full access",
                "future" to "future",
            )) {
            compose.runOnIdle {
                data.value =
                    session(SessionState.NEEDS_YOU, 89000, "unknown")
                        .copy(mode = id, created = 12000)
            }
            compose.onNodeWithText("Needs you: Request").assertIsDisplayed()
            compose.onNodeWithText("Permission mode: $label").assertIsDisplayed()
        }
        compose
            .onNodeWithText("Created: ${date.format(Instant.ofEpochSecond(12))}")
            .assertIsDisplayed()
        compose
            .onNodeWithText("Last activity: ${date.format(Instant.ofEpochSecond(89))}")
            .assertIsDisplayed()
    }

    @Test
    fun sessionAnnouncementUsesVisibilityBeforeReordering() = runTest {
        val fake = openList(200)
        fake.play("s99", Turn.APPROVAL)
        tag("session-s99").assertIsDisplayed()
        compose.onNodeWithText("\u2068New session\u2069 needs you: Approval").assertDoesNotExist()
        tag("sessions").performScrollToKey("s70")
        tag("session-s70").assertIsDisplayed()
        fake.play("s70", Turn.TRUST)
        tag("session-s70").assertDoesNotExist()
        compose.onNodeWithText("\u2068New session\u2069 needs you: Trust").assertIsDisplayed()
    }
}
