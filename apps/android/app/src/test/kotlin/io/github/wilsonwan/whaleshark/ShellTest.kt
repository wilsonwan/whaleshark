package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.os.Looper
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.machines.Machines
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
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
class ShellTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val app
        get() = compose.activity.application as ScriptedApp

    private val shell
        get() = app.shell

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun tap(name: String) {
        tag(name).performClick()
    }

    private fun awaitTag(name: String) {
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Before
    fun loaded() {
        awaitTag("add")
    }

    private fun assertControls() {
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

    private fun addManual() {
        tap("add")
        tag("save").assertIsNotEnabled()
        tag("name").performTextInput("studio")
        tag("user").performTextInput("sam")
        tag("host0").performTextInput("work.example")
        tag("save").assertIsEnabled().performScrollTo().performClick()
        awaitTag("trust")
    }

    private fun openSavedMachine(): MachineEntry {
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        val current = shell
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        runBlocking { current.load() }
        awaitTag("open-m")
        return entry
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
                    SessionPane("saved", state.value, directory.value, {}, {}, {}) { now }
                }
            }
        }
        compose.onNodeWithText("No sessions on Workbench yet.").assertIsDisplayed()
        compose.runOnIdle {
            directory.value =
                snapshot(
                    "server" to EntityData.Machine("Workbench"),
                    "s" to session(SessionState.DONE, title = "Test"),
                    "project" to EntityData.Project("app", "path", null),
                )
        }
        compose.onNodeWithContentDescription("Test, app, Done").assertIsDisplayed()
        compose.onNodeWithText("1m", useUnmergedTree = true).assertExists()
        now += 60000L
        compose.mainClock.advanceTimeBy(60000)
        compose.onNodeWithText("2m", useUnmergedTree = true).assertExists()
        compose.runOnIdle { state.value = MachineState.Reconnecting(0, "offline") }
        compose.onNodeWithText("Not up to date · Reconnecting in 0 s · offline").assertExists()
        compose.onNodeWithContentDescription("Test, app, Done").assertExists()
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
}
