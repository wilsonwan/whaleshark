package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.os.Looper
import android.view.KeyEvent
import androidx.activity.ComponentDialog
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.rules.ActivityScenarioRule
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.hub.HubWay
import io.github.wilsonwan.whaleshark.machines.Machines
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.setup.Outcome
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import java.time.ZoneId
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
import org.robolectric.shadows.ShadowDialog

internal class ScriptedHubPhone : HubPhone {
    override var exempt = false
    var starts = 0
    var alarms = 0
    var awake = 0

    override fun start() {
        starts++
    }

    override fun wakeLater() {
        alarms++
    }

    override fun wakeNoMore() {
        alarms = 0
    }

    override fun stayAwake(): () -> Unit {
        awake++
        return { awake-- }
    }
}

open class ScriptedApp : EndingApp() {
    override fun onCreate() {
        super.onCreate()
        runBlocking { lock.load() }
        start.finish()
    }

    fun restartWith(previous: ScriptedApp) {
        attachBaseContext(previous.baseContext)
        sessions = previous.sessions
        onCreate()
    }

    var latestRelease: () -> String = { throw java.io.IOException("offline") }

    internal val recognition = TestRecognition(installed = false)

    override fun createRecognition() = recognition

    internal val speakers = FakeSpeakers()

    override fun createReadAloudPlayer() =
        ReadAloudPlayer(scope, { speakers }, speakers.turn) { readAloudSettings.choice.speed }

    internal open val running = "1.0.0"

    override fun createUpdates(scope: kotlinx.coroutines.CoroutineScope) =
        Updates(this, scope, running, { latestRelease() }, { createInstall(scope) })

    internal var notesAnswer: (String) -> WebAnswer = { throw java.io.IOException("offline") }
    internal var notesVersion = "1.0.0"

    override fun createReleaseNotes() =
        ReleaseNotes(notesVersion) { url ->
            AnswerConnection(url, notesAnswer(url.toString()))
        }

    internal open fun createInstall(scope: kotlinx.coroutines.CoroutineScope): UpdateInstall? = null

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

    internal val hubPhone = ScriptedHubPhone()
    internal var hubWay: HubWay = { awaitCancellation() }

    override fun createHub(scope: kotlinx.coroutines.CoroutineScope) =
        HubOwner(
            this,
            scope,
            PreferencesStorage(OrderedPreferences("hub", scope, this)),
            hubPhone,
            { { work -> hubWay(work) } },
            { elapsed },
        )

    internal val panels = mutableMapOf<String, ServerPanel>()

    override fun createServerPanel(
        connection: MachineConnection,
        setup: io.github.wilsonwan.whaleshark.setup.MachineSetup,
    ) = panels[connection.entry.id] ?: super.createServerPanel(connection, setup)

    internal val conversationWorker by lazy { StandardTestDispatcher() }

    override fun runQueued() {
        conversationWorker.scheduler.runCurrent()
        super.runQueued()
    }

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
    var signIn: (suspend (SignInHandler) -> SignInResult)? = null
    var runs: suspend (String) -> SshCommand? = { null }
    var unreachable: UnreachableKind? = null
    var offlineAddress: Address? = null
    var reached = 0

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
                    signIn?.let {
                        return it(handler)
                    }
                    return try {
                        received.complete(handler.password())
                        SignInResult.Rejected
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        SignInResult.Failed(e)
                    }
                }

                override suspend fun run(command: String): SshCommand? = runs(command)

                override fun abort() = Unit

                override suspend fun close() = Unit
            }
        val client = SshClient { address, _, trusts ->
            if (address == offlineAddress)
                return@SshClient SshConnectResult.Unreachable(UnreachableKind.NoRoute)
            handshake?.await()
            if (trusts(offered)) SshConnectResult.Connected(remote)
            else SshConnectResult.HostKeyRefused
        }
        val probe =
            object : AddressProbe {
                override suspend fun find(host: String) = unreachable.takeIf {
                    it == UnreachableKind.Dns
                }

                override suspend fun reach(address: Address) = unreachable.also { reached++ }
            }
        engine = Machines(this, prompts, sealer, client, probe)
        return engine
    }
}

internal fun SemanticsNodeInteraction.reach(): SemanticsNodeInteraction {
    val scrolls =
        generateSequence(fetchSemanticsNode().parent) { it.parent }
            .any { SemanticsActions.ScrollBy in it.config }
    return if (scrolls) performScrollTo() else this
}

internal fun SemanticsNodeInteractionsProvider.more(id: String) {
    onNodeWithTag("session-$id").performTouchInput { longClick() }
}

internal val hasMore =
    SemanticsMatcher("has more actions") { node ->
        node.config.getOrNull(SemanticsActions.CustomActions).orEmpty().any {
            it.label == "More actions"
        }
    }

internal fun SemanticsNodeInteractionsProvider.openDetails() {
    onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
        .performClick()
    onNodeWithTag("menu-Details").performClick()
}

/** The sheet that is open. A snack bar is a pane that can be dismissed too, but a live one. */
internal val openSheet =
    SemanticsMatcher.keyIsDefined(SemanticsProperties.PaneTitle) and
        SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss) and
        SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion)

/** Without a [title] it closes the sheet that is open. */
internal fun SemanticsNodeInteractionsProvider.dismissSheet(title: String? = null) {
    val sheet =
        if (title == null) openSheet
        else SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, title)
    onNode(sheet).performSemanticsAction(SemanticsActions.Dismiss)
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class, qualifiers = "w400dp-h900dp")
abstract class ShellFixture(
    @get:Rule
    val compose: AndroidComposeTestRule<ActivityScenarioRule<MainActivity>, MainActivity> =
        createAndroidComposeRule<MainActivity>()
) {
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

    internal var commentStore = KeptComments()
    internal val seenPlaces = KeptPlaces()
    internal var foldStore = KeptFolds()
    internal var cardStore = KeptCards()
    internal var overviewStore = KeptOverviews()
    internal val drawings = ScriptedDrawings()
    internal val decoders = ScriptedDecoders()
    internal val costly = MutableStateFlow(false)
    internal var svgs: (ByteArray, PictureRoom) -> DecodedPicture? = { _, _ -> null }
    internal val pages = ScriptedPages()

    @Before
    fun loaded() {
        awaitTag("add")
        compose.waitUntil(10000) { app.watch.settingsLoaded }
    }

    internal fun dismissSheet(title: String? = null) = compose.dismissSheet(title)

    internal fun openForgeList() {
        tap("place-FORGE")
        awaitTag("forge-search-open")
        compose.waitForIdle()
    }

    internal fun openForgeFilters() {
        tap("forge-filters")
    }

    /** Lets the fake connection and the screen answer each other twice over. */
    internal fun TestScope.flush() {
        repeat(2) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
        compose.waitForIdle()
    }

    /** Waits for [name], letting the fake connection answer whatever the screen asks on the way. */
    internal fun TestScope.loaded(name: String) {
        repeat(8) {
            if (compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()) return
            testScheduler.runCurrent()
            compose.waitForIdle()
        }
        awaitTag(name)
    }

    /**
     * Does the item operation [name], from the bar or the page, or else from the item menu. On the
     * forge list, refresh and create are the list's own refresh action and New issue button.
     */
    internal fun op(name: String) {
        if (compose.onAllNodesWithTag(name).fetchSemanticsNodes().isEmpty()) {
            val pages = listOf("PR", "Issue", "Run", "Changes", "Log", "New issue")
            val menu =
                compose.onAllNodes(
                    SemanticsMatcher("item menu") { node ->
                        val tag = node.config.getOrNull(SemanticsProperties.TestTag)
                        tag != null &&
                            pages.any { tag == "menu-$it" || tag.startsWith("menu-$it #") }
                    }
                )
            if (menu.fetchSemanticsNodes().isEmpty()) {
                when (name) {
                    "forge-refresh" -> {
                        val actions =
                            tag("forge-rows")
                                .fetchSemanticsNode()
                                .config[SemanticsActions.CustomActions]
                        compose.runOnUiThread { actions.single { it.label == "Refresh" }.action() }
                    }
                    "write-CREATE" -> tap("forge-new")
                    else -> tag(name).assertExists()
                }
                return
            }
            menu.onFirst().performClick()
            awaitTag(name)
        }
        val node = tag(name)
        try {
            node.performScrollTo()
        } catch (_: AssertionError) {}
        node.performClick()
    }

    internal fun more(id: String) = compose.more(id)

    internal fun systemBack() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
    }

    internal fun dialogBack() {
        compose.runOnUiThread {
            val dialog = ShadowDialog.getShownDialogs().last { it.isShowing } as ComponentDialog
            dialog.onBackPressedDispatcher.onBackPressed()
        }
    }

    internal fun openSettings(page: String) {
        tap("side-sheet-open")
        if (page in listOf("projects", "agents"))
            tag("manage-$page").performScrollTo().performClick()
        else {
            tap("settings-open")
            val parent = settingsEntries.find { it.id == page }?.parent
            val first = parent ?: page
            tag("settings-list").performScrollToNode(hasTestTag("settings-$first"))
            tap("settings-$first")
            if (parent != null) tap("$parent-$page")
        }
    }

    internal fun filterBy(vararg chips: String) {
        tap("search")
        for (chip in chips) tag(chip).performScrollTo().performClick()
        tap("session-search-close")
    }

    internal fun awaitPermission(permission: String) {
        compose.waitUntil(10000) {
            shadowOf(compose.activity)
                .lastRequestedPermission
                ?.requestedPermissions
                ?.contains(permission) == true
        }
    }

    internal fun leaveGuide(file: String) {
        compose
            .onNode(hasTestTag("back") and hasAnyAncestor(hasTestTag("guide-$file")))
            .performClick()
    }

    internal fun openConnection(id: String = "m") {
        tap("side-sheet-open")
        tap("menu-connections")
        tap("open-$id")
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
        awaitTag("search")
        return entry
    }

    internal fun TestScope.supply(fake: FakeMachine) {
        val phone = app.phone
        app.sessions = { connection, project ->
            MachineSessions(
                    fake,
                    connection.entry.name,
                    backgroundScope,
                    project,
                    StandardTestDispatcher(testScheduler),
                    machineId = connection.entry.id,
                    drafts = app.drafts,
                    comments = commentStore,
                    folds = foldStore,
                    keptCards = cardStore,
                    overviews = overviewStore,
                    clock = testScheduler.timeSource,
                    places = seenPlaces,
                )
                .also {
                    it.fetchFirst = { phone.fetchBeforeWorktree }
                    it.changesStart = { phone.changesStart }
                    it.terminalDrawings = drawings
                    it.screenDecoders = decoders
                    it.costly = costly
                    it.drawSvg = { svg, room -> svgs(svg, room) }
                    it.browsers = Browsers(pages, backgroundScope)
                }
        }
    }

    internal suspend fun TestScope.openList(count: Int = 2): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project()) + (1..count).map { FakeMachine.session("s$it") },
            )
        openList(fake)
        return fake
    }

    internal suspend fun TestScope.openList(fake: FakeMachine, empty: Boolean = false) {
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag(if (empty) "home" else "sessions")
    }

    internal fun FakeMachine.timelineCalls() =
        calls
            .filter { it.method.startsWith("timeline.") }
            .map {
                it.method + " " + it.params.jsonObject.getValue("session").jsonPrimitive.content
            }
}

class ShellTest : ComputersFixture() {
    @Test
    fun aMissingListAfterDamageDoesNotEraseMessages() {
        val key = DraftKey("office", "s")
        val outbox = app.drafts.outbox
        compose.runOnIdle {
            outbox.change(key) { listOf(UnsentMessage("k", 1, Draft("waiting").saved())) }
        }
        val file = app.noBackupFilesDir.resolve("machines.json")
        file.writeText("{")
        runBlocking {
            outbox.save()
            shell.load()
            assertFalse(file.exists())
            assertTrue(outbox.has(key, "k"))
            shell.load()
        }
        assertTrue(outbox.has(key, "k"))
        assertTrue(key in OutboxFiles { app.noBackupFilesDir }.read())
    }

    @Test
    fun loadingConnectionsDropsOnlyMessagesOfMissingComputers() {
        val entry = openSavedMachine()
        val keep = DraftKey(entry.id, "s1")
        val gone = DraftKey("gone", "s1")
        val files = OutboxFiles { app.noBackupFilesDir }
        val outbox = app.drafts.outbox
        compose.runOnIdle {
            for (key in listOf(keep, gone)) {
                outbox.change(key) {
                    listOf(UnsentMessage(key.machine, 1, Draft("waiting").saved()))
                }
            }
        }
        runBlocking {
            outbox.save()
            shell.load()
        }
        assertEquals(setOf(keep), files.read().keys)
        assertTrue(outbox[gone].isEmpty())
    }

    @Test
    fun removingAConnectionDeletesItsSavedMessages() {
        val entry = openSavedMachine()
        val key = DraftKey(entry.id, "s1")
        val files = OutboxFiles { app.noBackupFilesDir }
        val outbox = app.drafts.outbox
        compose.runOnIdle {
            outbox.change(key) { listOf(UnsentMessage("k", 1, Draft("waiting").saved())) }
        }
        runBlocking { outbox.save() }
        assertTrue(key in files.read())
        openConnection(entry.id)
        tap("configure")
        tag("remove").performScrollTo().performClick()
        tap("confirm")
        compose.waitUntil(10000) { shell.machines.value!!.isEmpty() }
        assertTrue(outbox[key].isEmpty())
        val folder = app.noBackupFilesDir.resolve("outbox")
        compose.waitUntil(10000) { !folder.resolve(draftFileName(key)).exists() }
        assertTrue(files.read().isEmpty())
    }

    @Test
    fun anUnsentMessageIsThereAfterTheAppWasStopped() {
        val key = DraftKey(openSavedMachine().id, "s1")
        compose.runOnIdle { app.drafts[key] = Draft("not sent yet") }
        val folder = File(app.noBackupFilesDir, "drafts")
        compose.waitUntil(10000) {
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(1))
            folder.listFiles().orEmpty().any {
                it.extension == "json" && "not sent yet" in it.readText()
            }
        }
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        val fresh = ScriptedApp()
        fresh.restartWith(app)
        try {
            compose.waitUntil(10000) {
                shadowOf(Looper.getMainLooper()).idle()
                fresh.shell.machines.value != null
            }
            assertEquals("not sent yet", fresh.drafts[key].text)
        } finally {
            fresh.onTerminate()
        }
    }

    private fun addManual() {
        tap("add")
        tag("save").assertIsNotEnabled()
        tag("user").performTextInput("sam")
        tag("host0").performTextInput("work.example")
        tag("save").assertIsEnabled().performScrollTo().performClick()
        awaitTag("trust")
    }

    /** Refuses the question of the first connection, and leaves the page of the new computer. */
    private fun cancelAndLeave() {
        tap("cancel")
        awaitTag("start-connection")
        tap("start-later")
        awaitTag("home")
    }

    @Test
    fun anEmptyFieldShowsNoErrorUntilItIsEdited() {
        val error = SemanticsMatcher.keyIsDefined(SemanticsProperties.Error)
        tap("add")
        tag("user").assert(!error).performTextInput("sam smith")
        tag("user").assert(error).performTextClearance()
        tag("user").assert(error)
        tag("save").assertIsNotEnabled()
        tag("user").performTextInput("sam")
        tag("user").assert(!error)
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
        tap("start-scan")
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
        cancelAndLeave()
        tag("save").assertDoesNotExist()
        val entry = shell.machines.value!!.single().entry
        assertEquals(2, runBlocking { shell.pins(entry) }.size)
    }

    @Test
    fun connectOnlyAppearsWhenTheMachineNeedsSomeone() {
        val gate = CompletableDeferred<Unit>()
        app.handshake = gate
        openSavedMachine()
        openSettings("connections")
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("Connecting…").fetchSemanticsNodes().isNotEmpty()
        }
        tag("fix-m").assertDoesNotExist()
        gate.complete(Unit)
        awaitTag("fix-m")
        compose.onNodeWithText("Has a host key to check").assertExists()
    }

    @Test
    fun aComputerThatWaitsForThePersonIsTwoPressesFromTheSessionsList() = runTest {
        val fake = FakeMachine(backgroundScope, emptyList())
        supply(fake)
        openSavedMachine()
        compose.runOnIdle { app.start.finish() }
        val signIn = MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded)
        fake.disconnect(signIn)
        tag("home-connection").performScrollTo().performClick()
        tag("connect").assertIsDisplayed().assertTextEquals("Sign in")
        fake.disconnect(MachineState.Reconnecting(0, "offline"))
        tag("connect").assertIsDisplayed().assertTextEquals("Try again")
        fake.disconnect(MachineState.Idle)
        tag("connect").assertIsDisplayed().assertTextEquals("Connect")
        tap("back")
        fake.disconnect(signIn)
        tap("side-sheet-open")
        tag("menu-connections").assert(hasText("office needs you"))
        tag("fix-m").assertDoesNotExist()
    }

    @Test
    fun aComputerThatTakesOnlyKeysShowsTheLineToRunThere() = runTest {
        val fake = FakeMachine(backgroundScope, emptyList())
        supply(fake)
        openSavedMachine()
        openSettings("connections")
        fake.disconnect(MachineState.NeedsPerson(NeedsPersonReason.KeyNotKnown))
        tag("fix-m").assertTextEquals("Let it in")
        tap("open-m")
        tag("refusal").assertTextEquals("office does not know this phone yet.")
        awaitTag("let-in-line")
        val keys = shell.keys
        val key = runBlocking(Dispatchers.IO) { keys.getOrMake().publicKey }
        tag("let-in-line").assertTextEquals(letInCommand(key))
        tag("let-in-copy").assertIsEnabled()
        tag("connect").assertTextEquals("Try again")
    }

    @Test
    fun aChangedHostKeyIsReviewedAndNeverConnectedPast() = runTest {
        val fake = FakeMachine(backgroundScope, emptyList())
        supply(fake)
        openSavedMachine()
        openSettings("connections")
        fake.disconnect(
            MachineState.NeedsPerson(
                NeedsPersonReason.HostKeyChanged(
                    Address("work.example", 22),
                    "SHA256:old",
                    "SHA256:new",
                )
            )
        )
        tap("open-m")
        tag("refusal").assertTextEquals("The host key of office changed.")
        tag("connect").assertDoesNotExist()
        tag("let-in-line").assertDoesNotExist()
        tag("review-key").assertTextEquals("Review")
    }

    private fun TestScope.menuOfAnIdleMachine(): FakeMachine {
        val fake = FakeMachine(backgroundScope, emptyList())
        supply(fake)
        openSavedMachine()
        openSettings("connections")
        tag("fix-m").assertIsEnabled().assertTextEquals("Connect")
        return fake
    }

    private fun FakeMachine.show(state: MachineState, line: String) {
        disconnect(state)
        tag("open-m").assert(hasText(line))
    }

    @Test
    fun aMachineThatWasOnlyIdleShowsNoTroubleWhileItConnects() = runTest {
        val fake = menuOfAnIdleMachine()
        fake.show(MachineState.Connecting(person = false), "Connecting…")
        tag("fix-m").assertDoesNotExist()
    }

    @Test
    fun aMachineKeepsARealTroubleWhileItConnects() = runTest {
        val fake = menuOfAnIdleMachine()
        val unreachable = MachineState.Reconnecting(0, "offline")
        val signIn = MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded)
        for ((trouble, action) in listOf(unreachable to "Try again", signIn to "Sign in")) {
            fake.disconnect(trouble)
            tag("fix-m").assertIsEnabled().assertTextEquals(action)
            fake.show(MachineState.Connecting(person = false), "Connecting…")
            tag("fix-m").assertIsNotEnabled().assertTextEquals(action)
            fake.show(MachineState.Idle, "Not connected")
            tag("fix-m").assertIsEnabled().assertTextEquals("Connect")
            fake.show(MachineState.Connecting(person = false), "Connecting…")
            tag("fix-m").assertIsNotEnabled().assertTextEquals(action)
        }
    }

    @Test
    fun settingsAsksAboutAKeyTrustedAfterOpening() {
        val entry = openSavedMachine()
        openSettings("connections")
        awaitTag("fix-m")
        val gate = CompletableDeferred<Unit>()
        app.handshake = gate
        tap("fix-m")
        tap("open-m")
        tap("configure")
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
        awaitTag("connection")
        assertTrue(runBlocking { shell.pins(entry) }.isEmpty())
        assertEquals("new.example", shell.machines.value!!.single().entry.addresses.single().host)
    }

    @Test
    fun pairingChecksTheEditedUser() {
        openSavedMachine()
        tap("side-sheet-open")
        tap("add")
        tap("start-scan")
        val code =
            EXAMPLE.replace("100.101.102.103", "WORK.EXAMPLE").replace("user sam", "user joe")
        tag("paste").performTextReplacement(code)
        tag("save").assertIsEnabled()
        tag("user").performTextReplacement("sam")
        tag("save").assertIsNotEnabled()
        compose.onNodeWithText("This connection is already saved as office.").assertExists()
        tag("user").performTextReplacement("joe")
        tag("open-saved").assertDoesNotExist()
        tag("save").assertIsEnabled()
        tag("user").performTextReplacement("sam")
        tap("open-saved")
        awaitTag("connection")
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
    fun theFormSaysWhatUserAndHostAre() {
        tap("add")
        awaitTag("user")
        for (hint in listOf("The name you log in with", "Such as 192.168.1.20")) compose
            .onNodeWithText(hint, substring = true, useUnmergedTree = true)
            .assertExists()
    }

    @Test
    fun aHalfFilledConnectionIsStillThereAfterLeavingUntilItIsAdded() {
        tap("add")
        tag("host0").performTextInput("work.example")
        tag("user").performTextInput("sam")
        systemBack()
        tag("host0").assertDoesNotExist()
        tap("add")
        tag("host0").assertTextContains("work.example")
        tag("user").assertTextContains("sam")
        tag("save").performScrollTo().performClick()
        awaitTag("trust")
        assertTrue(shell.typed.isEmpty())
    }

    @Test
    fun aPastedCodeIsNotKeptForTheNextTime() {
        tap("add")
        tag("host0").performTextInput("work.example")
        systemBack()
        tap("start-scan")
        tag("paste").performScrollTo().performTextInput("my secret")
        systemBack()
        tap("start-scan")
        tag("paste").performScrollTo()
        compose.onNodeWithText("my secret").assertDoesNotExist()
        systemBack()
        tap("add")
        tag("host0").assertTextContains("work.example")
    }

    @Test
    fun aPastedAddressIsTakenApartAndThePortStaysAway() {
        tap("add")
        tag("port0").assertDoesNotExist()
        tag("host0").performTextReplacement("sam@work.example")
        tag("host0").assertTextContains("work.example")
        tag("user").assertTextContains("sam")
        tag("port0").assertDoesNotExist()
        tap("form-more")
        tag("port0").assertTextContains("22")
        tag("host0").performTextReplacement("joe@work.example:2222")
        tag("user").assertTextContains("joe")
        tag("port0").assertTextContains("2222")
        tag("save").assertIsEnabled()
    }

    @Test
    fun trustAndAnswer() {
        assertControls()
        addManual()
        assertControls()
        tap("trust-check")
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
        tag("answer").assertTextEquals("Password", "")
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
        cancelAndLeave()
        compose.waitUntil(10000) {
            shell.machines.value!!.single().connection!!.state.value is MachineState.NeedsPerson
        }
        openSettings("connections")
        val entry = shell.machines.value!!.single().entry
        assertTrue(runBlocking { shell.pins(entry) }.isEmpty())
        tap("fix-${entry.id}")
        awaitTag("trust")
        tap("cancel")
    }

    @Test
    fun pasteAndEditSurviveRecreation() {
        tap("start-scan")
        tag("paste").performTextReplacement(EXAMPLE.replace("192.168.1.20", "work.example"))
        tag("user").performTextReplacement("joe")
        compose.activityRule.scenario.recreate()
        awaitTag("save")
        tag("user").assertTextContains("joe")
        assertFalse(app.noBackupFilesDir.resolve("known-hosts.json").exists())
        tag("save").performScrollTo().performClick()
        awaitTag("answer")
        cancelAndLeave()
        val entry = shell.machines.value!!.single().entry
        assertEquals(2, runBlocking { shell.pins(entry) }.size)
        openConnection(entry.id)
        tap("configure")
        awaitTag("forget0")
        tap("forget0")
        assertEquals(2, runBlocking { shell.pins(entry) }.size)
        tap("confirm")
        compose.waitUntil(10000) { runBlocking { shell.pins(entry) }.size == 1 }
        tag("remove").performScrollTo().performClick()
        tap("confirm")
        compose.waitUntil(10000) { runBlocking { shell.pins(entry) }.isEmpty() }
        assertTrue(shell.machines.value!!.isEmpty())
        assertNull(app.engine.connections.get(entry.id))
        assertEquals("[]", app.noBackupFilesDir.resolve("machines.json").readText())
    }

    @Test
    fun phoneKeyAndReplacement() {
        app.noBackupFilesDir.resolve("phone-key.sealed").writeBytes(byteArrayOf(1))
        openSettings("key")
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
        tag("phone-guide").performScrollTo().performClick()
        awaitTag("guide-connect-your-phone.md")
        leaveGuide("connect-your-phone.md")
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
        awaitPermission(permission)
        val activity = compose.activity
        val request = shadowOf(activity).lastRequestedPermission
        assertEquals(listOf(permission), request.requestedPermissions.toList())
        compose.runOnUiThread {
            assertTrue(activity.activityResultRegistry.dispatchResult(request.requestCode, false))
        }
    }

    @Test
    fun cameraRefusalKeepsTheForm() {
        tap("start-scan")
        refuse(Manifest.permission.CAMERA)
        tag("app-settings").assertExists()
        tag("host0").assertDoesNotExist()
        tag("paste").performTextReplacement(EXAMPLE)
        tag("save").assertIsEnabled()
    }

    @Test
    fun lanRefusalKeepsTailnetConnectionAndBothPins() {
        tap("start-scan")
        compose.onNodeWithText(LAN_ASKED).assertDoesNotExist()
        tag("paste").performTextReplacement(EXAMPLE)
        compose.onNodeWithText(LAN_ASKED).assertExists()
        tag("save").performScrollTo().performClick()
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
        openConnection()
        tap("configure")
        awaitTag("forget0")
        tag("remove0").performScrollTo().performClick()
        tag("save").performScrollTo().performClick()
        awaitTag("confirm")
        assertEquals(2, runBlocking { current.pins(entry) }.size)
        tap("confirm")
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag("connection").fetchSemanticsNodes().isNotEmpty() ||
                compose
                    .onAllNodesWithText("Could not save", substring = true)
                    .fetchSemanticsNodes()
                    .isNotEmpty()
        }
        tag("connection").assertExists()
        assertEquals(1, current.machines.value!!.single().entry.addresses.size)
        assertEquals("m", file.read().entries.single().id)
        assertEquals(
            listOf(entry.addresses.last()),
            runBlocking { current.pins(entry) }.keys.toList(),
        )
    }

    @Test
    fun widthChangesKeepTheOpenPage() {
        addManual()
        cancelAndLeave()
        openConnection(shell.machines.value!!.single().entry.id)
        tag("home").assertDoesNotExist()
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("connection")
        tag("home").assertIsDisplayed()
        RuntimeEnvironment.setQualifiers("w400dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("connection")
        tag("home").assertDoesNotExist()
        tap("back")
        tag("connections").assertIsDisplayed()
        tap("back")
        tag("home").assertIsDisplayed()
    }

    @Test
    fun placesKeepTheOpenSession() = runTest {
        openList()
        tap("session-s1")
        tag("places").assertIsDisplayed()
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("conversation")
        tag("home").assertIsDisplayed()
        tap("place-FORGE")
        tag("conversation").assertDoesNotExist()
        tag("forge").assertIsDisplayed()
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings").assertIsDisplayed()
        assertControls()
        tap("place-SESSIONS")
        tag("conversation").assertIsDisplayed()
        tag("session-s1").assertIsSelected()
        systemBack()
        tag("conversation").assertDoesNotExist()
        tag("home").assertIsDisplayed()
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
        awaitTag("search")
        tap("side-sheet-open")
        tap("menu-connections")
        awaitTag("open-a")
        assertTrue(
            tag("open-a").getUnclippedBoundsInRoot().top <
                tag("open-b").getUnclippedBoundsInRoot().top
        )
        assertTrue(current.prompts.pending.value.isEmpty())
        assertControls()
    }

    private fun layout(wide: Boolean) {
        addManual()
        cancelAndLeave()
        compose.activityRule.scenario.recreate()
        openConnection(shell.machines.value!!.single().entry.id)
        if (wide) tag("home").assertIsDisplayed() else tag("home").assertDoesNotExist()
    }

    @Test @Config(qualifiers = "w599dp-h900dp") fun narrow() = layout(false)

    @Test @Config(qualifiers = "w600dp-h900dp") fun medium() = layout(true)

    @Test @Config(qualifiers = "w840dp-h900dp") fun expanded() = layout(true)

    @Test
    fun backFromSessionsLeavesTheActivity() = runTest {
        openList()
        tap("session-s1")
        tag("conversation").assertIsDisplayed()
        systemBack()
        tag("sessions").assertIsDisplayed()
        val activity = compose.activity
        systemBack()
        assertTrue(activity.isFinishing)
    }

    private fun narrowSession() = runTest {
        val fake = openList(2000)
        tag("toggle-session-list").assertDoesNotExist()
        tag("sessions").performScrollToKey("m/s800")
        val row = tag("session-s800")
        val before = row.getUnclippedBoundsInRoot().top
        row.assertContentDescriptionEquals("\u2068New session\u2069, Demo, fake, Idle")
            .assertHasClickAction()
            .performClick()
        tag("conversation").assertIsDisplayed()
        tag("home").assertDoesNotExist()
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

    private fun key(code: Int, down: Boolean, repeat: Int = 0) {
        val action = if (down) KeyEvent.ACTION_DOWN else KeyEvent.ACTION_UP
        val isCtrlUp = code == KeyEvent.KEYCODE_CTRL_LEFT && !down
        val meta = if (isCtrlUp) 0 else KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        compose.runOnIdle {
            compose.activity.window.callback.dispatchKeyEvent(
                KeyEvent(0, 0, action, code, repeat, meta)
            )
        }
        compose.waitForIdle()
    }

    private fun ctrl(down: Boolean) = key(KeyEvent.KEYCODE_CTRL_LEFT, down)

    private fun press(code: Int) {
        key(code, down = true)
        key(code, down = false)
    }

    private fun ctrlWith(number: Int) {
        ctrl(down = true)
        press(KeyEvent.KEYCODE_0 + number)
        ctrl(down = false)
    }

    private fun numbersInSight() =
        compose.onAllNodesWithTag("row-place", useUnmergedTree = true).fetchSemanticsNodes().size

    private fun FakeMachine.opened() =
        timelineCalls()
            .filter { it.startsWith("timeline.subscribe") }
            .map { it.substringAfterLast(' ') }

    private fun palette(words: String) {
        tap("command-palette")
        tag("palette-search").assertIsFocused().performTextInput(words)
    }

    @Test
    fun paletteOpensTheChosenCopyAndUsesTheFolderFormOnThatComputer() = runTest {
        val shared = "folder:atlas"
        val first = FakeMachine.project("a", "Atlas", "/maps", sharedKey = shared)
        val second = FakeMachine.project("b", "Atlas", "/books", sharedKey = shared)
        computers("desk" to listOf(first), "studio" to listOf(second))
        palette("atl")
        tap("palette-folder/shared:folder:atlas")
        tag("connection-studio").assertTextContains("/books").performClick()
        loaded("project-page")
        fun projects(id: String) =
            checkNotNull(shell.machines.value?.find { it.entry.id == id }?.sessions).projects
        assertEquals("b", projects("studio").editor?.id)
        assertNull(projects("desk").editor)
        systemBack()
        loaded("home")
        palette("add folder")
        tap("palette-command/ADD_FOLDER")
        tap("connection-studio")
        loaded("projects")
        tag("choose-connection").assertContentDescriptionEquals("Connection: studio")
        assertNotNull(projects("studio").adder)
        assertNull(projects("desk").adder)
    }

    @Test
    fun paletteOpensNestedSettingsAndTheTwoMenuDestinations() = runTest {
        openList()
        palette("voc")
        tap("palette-setting/word-list")
        loaded("word-list-settings")
        systemBack()
        loaded("settings-list")
        systemBack()
        loaded("home")
        palette("manage folders")
        tap("palette-setting/projects")
        loaded("project-list")
        systemBack()
        loaded("home")
        palette("arc")
        tap("palette-setting/archived")
        loaded("archive-search")
    }

    @Test
    fun paletteStartsOnlyAComposerAndLeavesItsDraftAloneOnDismissal() = runTest {
        val fake = openList()
        palette("sta")
        tap("palette-command/START")
        loaded("message")
        tag("message").performTextInput("Remember the paint")
        press(KeyEvent.KEYCODE_K)
        tag("palette-search").assertIsFocused().performTextInput("the")
        tag("palette-search").performKeyInput { pressKey(Key.Escape) }
        tag("palette-search").assertDoesNotExist()
        tag("message").assertTextContains("Remember the paint")
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    private suspend fun TestScope.openPaletteRows(): FakeMachine {
        val rows =
            (1..15).map { n ->
                FakeMachine.session("s$n").sessionData {
                    put("title", "Raven $n")
                    put("lastActivity", 100 - n)
                }
            }
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()) + rows)
        openList(fake)
        return fake
    }

    @Test
    @Config(qualifiers = "w320dp-h560dp")
    fun arrowsKeepTheHighlightedSessionVisibleAndEnterOpensItOnce() = runTest {
        val fake = openPaletteRows()
        press(KeyEvent.KEYCODE_K)
        val field = tag("palette-search").assertIsFocused()
        field.performTextInput("rav")
        tag("palette-session/m/s1").assertIsSelected().assertTextContains("Ctrl+1")
        repeat(12) { field.performKeyInput { pressKey(Key.DirectionDown) } }
        tag("palette-session/m/s13").assertIsDisplayed().assertIsSelected()
        field.performKeyInput { pressKey(Key.DirectionUp) }
        tag("palette-session/m/s12").assertIsDisplayed().assertIsSelected()
        field.performKeyInput { pressKey(Key.Enter) }
        loaded("conversation")
        flush()
        assertEquals(listOf("s12"), fake.opened())
        press(KeyEvent.KEYCODE_K)
        field.assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w320dp-h560dp")
    fun touchReachesTheLastSessionBeyondTheNineKeyboardShortcuts() = runTest {
        val fake = openPaletteRows()
        palette("rav")
        val list = tag("palette-results")
        for (n in 1..15) {
            list.performScrollToKey("session/m/s$n")
            val row = tag("palette-session/m/s$n").assertIsDisplayed()
            if (n <= 9) row.assertTextContains("Ctrl+$n")
            else row.assert(hasText("Ctrl+", substring = true).not())
        }
        tag("palette-search").assertIsDisplayed()
        tap("palette-session/m/s15")
        loaded("conversation")
        flush()
        assertEquals(listOf("s15"), fake.opened())
    }

    @Test
    fun theDialogTakesTheNumberAndTheListGetsItBackAfterClosing() = runTest {
        val fake = openList(3)
        press(KeyEvent.KEYCODE_K)
        tag("palette-command/SETTINGS").assertTextContains("Ctrl+4")
        compose.runOnIdle {
            val dialog = ShadowDialog.getShownDialogs().last { it.isShowing }
            val ctrl = KeyEvent.META_CTRL_ON
            for (repeat in 0..2) dialog.dispatchKeyEvent(
                KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_4, repeat, ctrl)
            )
            dialog.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_4))
        }
        loaded("settings-list")
        systemBack()
        loaded("home")
        assertTrue(fake.opened().isEmpty())
        ctrlWith(2)
        loaded("conversation")
        flush()
        assertEquals(listOf("s2"), fake.opened())
    }

    @Test
    fun paletteDoesNotActThroughSelectionASheetOrTheLock() = runTest {
        openList()
        fun blocked() {
            press(KeyEvent.KEYCODE_K)
            tag("palette-search").assertDoesNotExist()
        }
        tap("select-sessions")
        blocked()
        tap("selection-close")
        more("s1")
        blocked()
        dismissSheet()
        app.lock.confirm = { _, _, _ -> }
        compose.runOnIdle {
            app.lock.turn(true)
            app.lock.leaving()
            app.lock.shown()
        }
        tag("app-lock").assertExists()
        blocked()
        compose.runOnIdle {
            app.lock.unlocked()
            app.lock.turn(false)
        }
    }

    @Test
    fun aVanishedSessionCannotRedirectAnOldClickToTheOtherComputer() = runTest {
        val row = FakeMachine.session("same").sessionData { put("title", "Lighthouse") }
        val entities = listOf(FakeMachine.project(), row)
        val fakes = computers("desk" to entities, "studio" to entities)
        palette("lig")
        val click =
            tag("palette-session/studio/same")
                .fetchSemanticsNode()
                .config[SemanticsActions.OnClick]
                .action!!
        fakes.getValue("studio").removeSession("same")
        settle()
        compose.runOnIdle { runCatching { click() } }
        settle()
        tag("conversation").assertDoesNotExist()
        assertTrue(fakes.values.all { it.opened().isEmpty() })
    }

    @Test
    fun offlineSearchStillOpensAppearanceAndSkipsUnavailableCommands() = runTest {
        val fake = openList()
        fake.drop()
        flush()
        tap("command-palette")
        tag("palette-command/START").assertIsNotEnabled()
        tag("palette-command/ADD_FOLDER").assertIsNotEnabled()
        tag("palette-command/ADD_CONNECTION").assertIsSelected()
        compose.onNodeWithText("Results may be incomplete.").assertExists()
        tag("palette-search").performTextInput("the")
        tap("palette-setting/appearance")
        loaded("appearance")
    }

    @Test
    fun ctrlAndANumberOpenARowOnceAndHoldingCtrlShowsTheNumbers() = runTest {
        val fake = openList(3)
        ctrl(down = true)
        compose.mainClock.advanceTimeBy(200)
        assertEquals(0, numbersInSight())
        compose.mainClock.advanceTimeBy(150)
        assertEquals(3, numbersInSight())
        press(KeyEvent.KEYCODE_C)
        assertEquals(0, numbersInSight())
        compose.mainClock.advanceTimeBy(1000)
        assertEquals(0, numbersInSight())
        ctrl(down = false)
        ctrl(down = true)
        compose.mainClock.advanceTimeBy(350)
        assertEquals(3, numbersInSight())
        compose.runOnIdle { compose.activity.onWindowFocusChanged(false) }
        assertEquals(0, numbersInSight())
        compose.runOnIdle { compose.activity.onWindowFocusChanged(true) }
        ctrl(down = false)
        ctrlWith(7)
        tag("sessions").assertIsDisplayed()
        ctrl(down = true)
        key(KeyEvent.KEYCODE_2, down = true)
        for (repeat in 1..3) key(KeyEvent.KEYCODE_2, down = true, repeat)
        key(KeyEvent.KEYCODE_2, down = false)
        ctrl(down = false)
        tag("conversation").assertIsDisplayed()
        testScheduler.runCurrent()
        assertEquals(listOf("s2"), fake.opened())
    }

    @Test
    fun ctrlAndANumberGoOnFromAConversationByTheOrderTheListHadAndKeepTheDraft() = runTest {
        val fake = openList(3)
        tap("session-s1")
        loaded("message")
        tag("message").performClick().performTextReplacement("keep this draft")
        ctrlWith(3)
        testScheduler.runCurrent()
        assertEquals(listOf("s1", "s3"), fake.opened())
        loaded("message")
        tag("message").assert(hasText("keep this draft").not())
        ctrlWith(1)
        testScheduler.runCurrent()
        assertEquals(listOf("s1", "s3", "s1"), fake.opened())
        loaded("message")
        tag("message").assertTextContains("keep this draft")
        ctrlWith(1)
        testScheduler.runCurrent()
        assertEquals(3, fake.opened().size)
        systemBack()
        tag("sessions").assertIsDisplayed()
    }

    @Test
    fun ctrlAndANumberKeepTheOrderWhenTheActivityStartsAgain() = runTest {
        val fake = openList(3)
        tap("session-s1")
        loaded("message")
        compose.activityRule.scenario.recreate()
        loaded("message")
        tag("sessions").assertDoesNotExist()
        ctrlWith(2)
        testScheduler.runCurrent()
        assertEquals("s2", fake.opened().last())
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun besideAConversationTheNumbersStayFromOneToTheNext() = runTest {
        openList(3)
        tap("session-s1")
        loaded("message")
        tag("message").performClick().performTextReplacement("keep this draft")
        ctrl(down = true)
        compose.mainClock.advanceTimeBy(350)
        assertEquals(3, numbersInSight())
        for (number in 2..3) {
            press(KeyEvent.KEYCODE_0 + number)
            tag("session-s$number").assertIsSelected()
            assertEquals(3, numbersInSight())
        }
        ctrl(down = false)
        assertEquals(0, numbersInSight())
        ctrlWith(1)
        loaded("message")
        tag("message").assertTextContains("keep this draft")
    }

    @Test
    fun ctrlAndANumberDoNothingUnderASheetDuringASearchAndWhileLocked() = runTest {
        val fake = openList(3)
        fun nothing() {
            ctrl(down = true)
            compose.mainClock.advanceTimeBy(350)
            assertEquals(0, numbersInSight())
            press(KeyEvent.KEYCODE_2)
            ctrl(down = false)
            testScheduler.runCurrent()
            assertEquals(emptyList<String>(), fake.opened())
        }
        more("s1")
        compose.waitUntil { compose.activity.covers > 0 }
        nothing()
        dismissSheet()
        compose.waitUntil { compose.activity.covers == 0 }
        tap("search")
        nothing()
        tap("session-search-close")
        app.lock.confirm = { _, _, _ -> }
        compose.runOnIdle {
            app.lock.turn(true)
            app.lock.leaving()
            app.lock.shown()
        }
        tag("app-lock").assertExists()
        nothing()
        compose.runOnIdle { app.lock.unlocked() }
        ctrlWith(2)
        testScheduler.runCurrent()
        assertEquals(listOf("s2"), fake.opened())
        compose.runOnIdle { app.lock.turn(false) }
    }

    private fun wideSession() = runTest {
        val fake = openList()
        tag("session-s1").assertIsNotSelected()
        tag("session-s2").assertIsNotSelected()
        tag("new-project").assertIsDisplayed()
        tag("new-session").assertDoesNotExist()
        val composer = tag("start-composer")
        assertTrue(
            tag("home").getUnclippedBoundsInRoot().right <= composer.getUnclippedBoundsInRoot().left
        )
        val toggle = tag("toggle-session-list")
        val control = toggle.getUnclippedBoundsInRoot()
        val grip = tag("session-list-grip").getUnclippedBoundsInRoot()
        val rail = tag("places").getUnclippedBoundsInRoot()
        val title =
            compose
                .onNode(
                    hasText("New session") and
                        SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)
                )
                .getUnclippedBoundsInRoot()
        assertTrue(control.left >= composer.getUnclippedBoundsInRoot().left)
        assertTrue(control.right <= title.left && title.top < control.bottom)
        assertTrue(grip.left >= tag("home").getUnclippedBoundsInRoot().right)
        assertTrue(grip.right <= control.left)
        assertTrue(kotlin.math.abs((grip.top + grip.bottom - rail.top - rail.bottom).value) < 2)
        tap("session-s1")
        assertEquals(control, toggle.getUnclippedBoundsInRoot())
        composer.assertDoesNotExist()
        tag("session-s1")
            .assertIsSelected()
            .assertHasClickAction()
            .assertContentDescriptionEquals("\u2068New session\u2069, Demo, fake, Idle")
        tag("session-s2").assertIsNotSelected()
        assertTrue(
            tag("home").getUnclippedBoundsInRoot().right <=
                tag("conversation").getUnclippedBoundsInRoot().left
        )
        assertControls()
        testScheduler.runCurrent()
        tap("session-s2")
        tag("session-s2").assertIsSelected()
        testScheduler.runCurrent()
        tag("back").assertDoesNotExist()
        systemBack()
        tag("home").assertIsDisplayed()
        composer.assertIsDisplayed()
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

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun newSessionClearsTheSelectionAndKeepsTheListVisible() = runTest {
        openList()
        tap("session-s1")
        tap("new-session")
        tag("session-s1").assertIsNotSelected()
        tag("conversation").assertDoesNotExist()
        tag("start-composer").assertIsDisplayed()
        tag("message").assertIsFocused()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun focusingTheWideComposerKeepsTheProjectChosenBeforeTyping() = runTest {
        val fake = openList()
        fake.change(FakeMachine.project("other", "Other", "/other"))
        testScheduler.runCurrent()
        tag("message").assertIsNotFocused()
        tap("new-project")
        tap("new-project-other")
        tap("message")
        tag("message").assertIsFocused()
        tag("new-project").assertContentDescriptionEquals("Folder: Other")
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun wideComposerAppearsAsProjectsArriveAcrossConnections() = runTest {
        val entries =
            listOf("one", "two").map { id ->
                MachineEntry(id, id, "sam", listOf(Address("$id.example", 22)))
            }
        val servers = entries.associate { it.id to FakeMachine(backgroundScope, emptyList()) }
        app.sessions = { connection, project ->
            MachineSessions(
                servers.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        }
        for (server in servers.values) server.connect()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        shell.load()
        awaitTag("home")
        tag("start-composer").assertDoesNotExist()
        servers.getValue("two").change(FakeMachine.project())
        testScheduler.runCurrent()
        awaitTag("new-project")
        tag("new-project").assertContentDescriptionEquals("Folder: Demo")
        tag("message").assertIsNotFocused().performClick()
        tag("message").assertIsFocused()
        tag("model").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun hidingTheListGivesTheDraftTheWholePaneAndKeepsTheScrollPosition() = runTest {
        openList(200)
        tag("sessions").performScrollToKey("m/s100")
        val before = tag("session-s100").getUnclippedBoundsInRoot().top
        tap("message")
        tag("message").performTextReplacement("keep this draft")
        val composer = tag("start-composer")
        val left = composer.getUnclippedBoundsInRoot().left
        val toggle = tag("toggle-session-list")
        toggle.assertContentDescriptionEquals("Hide session list").performClick()
        tag("session-list-grip").assertDoesNotExist()
        assertTrue(
            toggle.getUnclippedBoundsInRoot().left >= tag("places").getUnclippedBoundsInRoot().right
        )
        tag("home").assertDoesNotExist()
        tag("message").assertTextContains("keep this draft")
        assertEquals(
            tag("places").getUnclippedBoundsInRoot().right + paneGap / 2,
            composer.getUnclippedBoundsInRoot().left,
        )
        toggle.assertContentDescriptionEquals("Show session list").performClick()
        tag("message").assertTextContains("keep this draft")
        assertEquals(left, composer.getUnclippedBoundsInRoot().left)
        assertEquals(before, tag("session-s100").getUnclippedBoundsInRoot().top)
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun dividerTracksTheDragAndRemembersTheWidthAcrossWindowChanges() = runTest {
        val fake = openList()
        tap("session-s1")
        testScheduler.runCurrent()
        val grip = tag("session-list-grip")
        fun left() = tag("conversation").getUnclippedBoundsInRoot().left
        val before = left()
        grip.performTouchInput {
            down(center)
            moveBy(Offset(28.dp.toPx(), 0f))
            moveBy(Offset(44.dp.toPx(), 0f))
        }
        compose.mainClock.advanceTimeBy(32)
        assertTrue(left() > before + 35.dp)
        grip.performTouchInput {
            moveBy(Offset(30.dp.toPx(), 0f))
            up()
        }
        val after = left()
        assertTrue(after > before + 70.dp)
        for (width in listOf(600, 400, 840)) {
            RuntimeEnvironment.setQualifiers("w${width}dp-h900dp")
            compose.activityRule.scenario.recreate()
            awaitTag("conversation")
            testScheduler.runCurrent()
            if (width == 600) assertTrue(left() < after)
            if (width == 400) grip.assertDoesNotExist()
        }
        assertEquals(after, left())
        tag("session-s1").assertIsSelected()
        assertEquals(listOf("timeline.subscribe s1"), fake.timelineCalls())
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun theListAnimatesBothWaysFromItsCustomWidth() = runTest {
        openList()
        tap("message")
        tag("message").performTextReplacement("keep this draft")
        val grip = tag("session-list-grip")
        fun left() = tag("start-composer").getUnclippedBoundsInRoot().left
        val before = left()
        grip.performTouchInput { swipe(center, center + Offset(70.dp.toPx(), 0f), 250) }
        val expanded = left()
        assertTrue(expanded > before + 40.dp)
        val collapsed = tag("places").getUnclippedBoundsInRoot().right + paneGap / 2
        val toggle = tag("toggle-session-list")
        compose.mainClock.autoAdvance = false
        try {
            repeat(2) { step ->
                toggle.performClick()
                compose.mainClock.advanceTimeBy(140)
                assertTrue(left() > collapsed && left() < expanded)
                compose.mainClock.advanceTimeBy(350)
                assertEquals(if (step == 0) collapsed else expanded, left())
            }
        } finally {
            compose.mainClock.autoAdvance = true
        }
        grip.performTouchInput { swipe(center, center - Offset(310.dp.toPx(), 0f), 350) }
        tag("home").assertDoesNotExist()
        toggle.performClick()
        assertEquals(expanded, left())
        tag("message").assertTextContains("keep this draft")
    }

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun theMinimumSplitKeepsBothHeadersUsableAtLargeText() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        openList()
        tap("session-s1")
        testScheduler.runCurrent()
        tag("session-list-grip").performTouchInput {
            swipe(center, center + Offset(80.dp.toPx(), 0f), 200)
        }
        tag("toggle-session-list").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        tag("new-session").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        tag("search").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        tag("session-s1").assertIsSelected()
        tag("conversation").assertWidthIsAtLeast(264.dp)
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
            else tag("home").assertDoesNotExist()
            testScheduler.runCurrent()
            assertEquals(listOf("timeline.subscribe s1"), fake.timelineCalls())
        }
        tap("back")
        tag("home").assertIsDisplayed()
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
        fun rotate(written: String, field: String = "message") {
            compose.activityRule.scenario.recreate()
            awaitTag(field)
            testScheduler.runCurrent()
            tag(field).assertTextContains(written)
        }
        for (method in listOf("sessions.setMode", "sessions.stop")) {
            val gate = fake.hold(method)
            fake.failNext(method, "internal", "try later")
            val button =
                when (method) {
                    "sessions.setMode" -> "sheet-mode"
                    else -> {
                        fake.play("s1", Turn.QUESTION)
                        testScheduler.runCurrent()
                        compose.collapseRequest()
                        tag("message").performTextReplacement("")
                        "stop"
                    }
                }
            if (button == "sheet-mode") {
                tap("message")
                tap("model")
            }
            tap(button)
            if (button == "sheet-mode") tap("sheet-mode-auto")
            testScheduler.runCurrent()
            rotate(if (button == "stop") "" else "one")
            tag(button).assertIsNotEnabled()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(1, fake.params(method).size)
            if (button == "sheet-mode") dismissSheet("Model")
        }
        compose.showRequest()
        tag("written-0").performTextReplacement("half written")
        rotate("half written", "written-0")
        compose
            .onNodeWithText("Fake agent has a question")
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
        val answer = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "internal", "echoed")
        tap("send-answer")
        testScheduler.runCurrent()
        rotate("half written", "written-0")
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
                "Demo · In the background: waithidden character U+200B",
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
        tap("search")
        tag("project-p").assertTextEquals("Demo").assertIsNotSelected()
        tag("filter-all").assertTextEquals("All").assertIsSelected()
        assertControls()
        tap("project-p")
        tag("project-p").assertIsSelected()
        tap("session-search-close")
        fake.drop()
        tag("side-sheet-open").assert(hasStateDescription("A connection needs attention"))
        tap("session-s2")
        testScheduler.runCurrent()
        compose.onNodeWithText("Waiting for connection").assertIsDisplayed()
        fake.restart()
        testScheduler.runCurrent()
        tag("conversation").assertIsDisplayed()
        compose.onNodeWithText("Waiting for connection").assertDoesNotExist()
        compose.openDetails()
        compose.onNodeWithText("Ask for everything").assertExists()
        dismissSheet("Details")
        assertEquals(listOf("timeline.subscribe s2"), fake.timelineCalls())
        tap("back")
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Demo")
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
        compose.onNodeWithText("Fake agent has a question").assert(polite)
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
        compose.onNodeWithText("Needs you").assertIsDisplayed()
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
        filterBy("project-p")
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
        tag("chip-project").assertDoesNotExist()
        assertNull(shell.machines.value!!.single().project.value)
        replace("192.168.1.3")
        assertNull(shell.machines.value!!.single().sessions)
        tap("side-sheet-open")
        tag("menu-connections").assert(hasText("office needs you")).performClick()
        compose.onNodeWithText("Needs access to your local network").assertIsDisplayed()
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
        filterBy("filter-m", "project-empty")
        compose.onNodeWithText("No sessions in Demo.").assertExists()
        tag("session-s").assertDoesNotExist()
        fake.change(project("Renamed"))
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Renamed")
        compose.onNodeWithText("No sessions in Renamed.").assertExists()
        tap("chip-project")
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
        compose.openDetails()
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
        compose.onNodeWithText(project).assertIsDisplayed()
        val long = "😀".repeat(200)
        for (state in SessionState.entries) {
            compose.runOnIdle { data.value = session(state, title = long + "more") }
            compose.onNodeWithText(long).assertIsDisplayed()
            compose
                .onNodeWithText(project)
                .assert(
                    SemanticsMatcher.expectValue(
                        SemanticsProperties.StateDescription,
                        data.value.status().words,
                    )
                )
        }
        compose.openDetails()
        compose.onAllNodesWithText(project).assertCountEquals(2).onLast().assertIsDisplayed()
        compose.onNodeWithText("office").assertIsDisplayed()
        compose.onNodeWithText("agent").assertIsDisplayed()
        val time = TimeWords(ZoneId.systemDefault(), hours24 = false)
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
            compose.onNodeWithText(label).performScrollTo().assertIsDisplayed()
        }
        compose.onNodeWithText(time.dated(12000)).assertIsDisplayed()
        compose.onNodeWithText(time.dated(89000)).assertIsDisplayed()
    }

    @Test
    fun sessionAnnouncementUsesVisibilityBeforeReordering() = runTest {
        val fake = openList(200)
        val away = tag("session-s99")
        away.assertDoesNotExist()
        fake.play("s99", Turn.APPROVAL)
        compose.onNodeWithText("\u2068New session\u2069 needs you: Approval").assertDoesNotExist()
        tag("sessions").performScrollToKey("m/s70")
        tag("session-s70").assertIsDisplayed()
        fake.play("s70", Turn.TRUST)
        compose.onNodeWithText("\u2068New session\u2069 needs you: Trust").assertIsDisplayed()
    }
}
