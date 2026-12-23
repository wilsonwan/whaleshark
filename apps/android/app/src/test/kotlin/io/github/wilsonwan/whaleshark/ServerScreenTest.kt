package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.Status as ServerStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment

private val connectedServer =
    MachineState.Connected(AppInfo("server", "1.0.0"), emptyList(), emptyList())
private val missing = MachineState.NotInstalled(NotInstalledReason.Missing, 0)
private val old = MachineState.NotInstalled(NotInstalledReason.Old, 0)
private const val exception =
    "The server on office is too old for this app to see whether a session is working there. Without that information, Update when idle would wait forever. Updating restarts the server. Any turn running there will be cut short and recorded as interrupted."
private const val admin =
    "office needs an administrator for this. Run sudo loginctl enable-linger <user> on office, then press Check again."

private fun version(text: String) = checkNotNull(ServerVersion.parse(text))

private fun offer(
    status: ServerStatus? = ServerStatus.OLDER,
    idle: Idle = Idle.IDLE,
    confirmation: String? = null,
    message: String? = null,
    linger: String = "yes",
    plan: Preview? = null,
    release: String? = "2.0.0",
    replaces: Boolean = false,
): ServerOffer {
    val installed =
        if (status == ServerStatus.NOT_INSTALLED) null
        else if (status == ServerStatus.CURRENT) version("2.0.0") else version("1.0.0")
    val facts =
        Probe(
            "Linux",
            "aarch64",
            "glibc 2.38",
            true,
            linger,
            "curl",
            "apt",
            emptyList(),
            123,
            installed,
            listOf(version("0.9.0"), version("2.1.0")),
            Cpu.ARM64,
            123456,
            null,
            null,
            replaces,
            update = null,
            result = null,
        )
    return ServerOffer(
        facts,
        status,
        message,
        idle,
        confirmation,
        release != null && status == ServerStatus.NOT_INSTALLED,
        release != null && status == ServerStatus.OLDER,
        release != null && status == ServerStatus.OLDER && confirmation == null,
        confirmation == null,
        plan,
        null,
        replaces,
    )
}

private class ScriptedPanel(state: MachineState, initial: ServerOffer?, release: String?) :
    ServerPanel {
    val link = MutableStateFlow(state)
    val calls = mutableListOf<ServerCommand>()
    var closed = false

    override fun close() {
        closed = true
    }

    var display by mutableStateOf(ServerView(release, Any(), initial))
    var onCall: (ServerCommand) -> Unit = {}

    @Composable override fun view() = display

    override fun current() = display

    override fun send(command: ServerCommand, shown: ServerView) {
        if (command != ServerCommand.CANCEL) assertEquals(display, shown)
        else assertSame(display.offer, shown.offer)
        calls.add(command)
        onCall(command)
    }

    fun show(offer: ServerOffer?) {
        display = display.copy(offer = offer)
    }

    fun idle(value: Idle) = show(checkNotNull(display.offer).copy(idle = value))

    fun report(progress: Progress, failure: ServerFailure? = null) {
        display = display.copy(progress = progress, failure = failure)
    }

    fun preview(plan: Preview) {
        show(checkNotNull(display.offer).copy(plan = plan))
        report(Progress(Operation.PREVIEW, result = Outcome.Reviewed(plan)))
    }
}

class ServerScreenTest : ShellFixture() {
    private fun TestScope.machine(
        state: MachineState = connectedServer,
        initial: ServerOffer? = offer(),
        release: String? = "2.0.0",
        menu: Boolean = true,
    ): ScriptedPanel {
        val panel = ScriptedPanel(state, initial, release)
        app.panels["m"] = panel
        app.sessions = { connection, project ->
            val link =
                object : MachineLink by FakeMachine(backgroundScope) {
                    override val state =
                        (app.panels.getValue(connection.entry.id) as ScriptedPanel).link
                }
            MachineSessions(link, connection.entry.name, backgroundScope, project)
        }
        openSavedMachine()
        if (menu) tap("side-sheet-open")
        return panel
    }

    private fun card() {
        tap("open-m")
        awaitTag("connection")
        if (!shell.machines.value!!.single().sessions!!.link.state.value.needsServerCard())
            tap("server")
        awaitTag("server-card")
    }

    private fun text(part: String) {
        compose
            .onAllNodesWithText(part, substring = true)
            .assertAny(hasText(part, substring = true))
    }

    @Test
    fun cardProbesOnceOnEachOpeningAndChecksAgainOnlyByRequest() = runTest {
        val panel = machine(initial = null)
        assertTrue(panel.calls.isEmpty())
        card()
        panel.display = panel.display.copy(checking = true)
        text("Checking office…")
        tag("server-check").assertIsNotEnabled().assertTextEquals("Check again")
        tag("server-offer").assertDoesNotExist()
        panel.display =
            panel.display.copy(
                checking = false,
                failure =
                    ServerFailure(
                        "Could not read the computer's setup information.",
                        NeedsPersonReason.SignInNeeded,
                    ),
            )
        text("Could not read")
        tag("server-offer").assertDoesNotExist()
        text("Needs you · sign-in needed")
        tag("server-check").assertTextEquals("Sign in")
        assertEquals(listOf(ServerCommand.OPEN), panel.calls)
        tap("server-check")
        val change =
            NeedsPersonReason.HostKeyChanged(
                Address("work.example", 22),
                "SHA256:old",
                "SHA256:new",
            )
        panel.report(Progress(Operation.PROBE), ServerFailure("Changed", change))
        text("Stored: SHA256:old")
        text("Offered: SHA256:new")
        tag("trust").assertDoesNotExist()
        tap("back")
        tap("server")
        awaitTag("server-card")
        assertEquals(
            listOf(ServerCommand.OPEN, ServerCommand.CHECK, ServerCommand.OPEN),
            panel.calls,
        )
        assertControls()
    }

    @Test
    fun factsAndMissingToolsNeverInventAnOffer() = runTest {
        val panel = machine(missing, null)
        tag("server-offer-m").assertDoesNotExist()
        card()
        panel.show(
            offer(
                ServerStatus.UNSUPPORTED,
                message = "Not supported. office runs BSD. The server runs on Linux.",
            )
        )
        text("Not supported. office runs BSD.")
        tag("server-offer").assertDoesNotExist()
        panel.show(offer(ServerStatus.MISSING_TOOLS, message = "Missing tools. office needs tar."))
        text("office needs tar.")
        tag("server-offer").assertIsNotEnabled().assertTextEquals("Update the server to 2.0.0")
        val tools = checkNotNull(panel.display.offer)
        panel.show(tools.copy(facts = tools.facts.copy(current = null)))
        tag("server-offer").assertIsNotEnabled().assertTextEquals("Install the server")
        panel.show(offer(ServerStatus.CURRENT))
        text("Installed server 2.0.0")
        tag("server-offer").assertDoesNotExist()
        panel.show(offer(ServerStatus.NOT_INSTALLED))
        text("Whaleshark is not installed on office.")
        tag("server-offer").assertTextEquals("Install the server")
        panel.show(offer())
        text("Installed server 1.0.0")
        text("Kept versions: 0.9.0, 2.1.0")
        tag("server-offer").assertTextEquals("Update the server to 2.0.0")
        assertControls()
    }

    @Test
    fun withoutAReleaseKeepFactsRollbackAndLinger() = runTest {
        val panel = machine(missing, offer(ServerStatus.NOT_INSTALLED, release = null), null)
        tag("server-offer-m").assertDoesNotExist()
        card()
        text("This build of the app carries no server release.")
        tag("server-offer").assertDoesNotExist()
        val kept = "1.0.0+" + "a".repeat(58)
        assertEquals(64, kept.length)
        assertNull(ServerVersion.parse(kept + "a"))
        val state = offer(null, linger = "no", release = null)
        panel.show(
            state.copy(
                facts =
                    state.facts.copy(versions = (1..7).map { version("0.0.$it") } + version(kept))
            )
        )
        text("0.0.7, $kept")
        tag("server-preview").assertTextEquals("Roll back to 0.0.7…")
        tag("server-linger").assertIsEnabled()
        tag("server-offer").assertDoesNotExist()
    }

    @Test
    fun incompatibleDirectionsAndOldAttachUseTheEngineOffer() = runTest {
        val panel = machine(old, offer(confirmation = exception))
        tag("server-offer-m").assertTextEquals("Update the server to 2.0.0 on office")
        panel.link.value = MachineState.Incompatible(AppInfo("server", "3.0.0"), 2)
        panel.show(
            offer(
                ServerStatus.NEWER,
                message = "The server on office is newer than this app. Update this app.",
            )
        )
        tag("server-offer-m").assertDoesNotExist()
        card()
        text("Update this app.")
        text("speaks protocol 2")
        text("Server version 3.0.0")
        panel.link.value = MachineState.Incompatible(AppInfo("server", "1.0.0"), 0)
        panel.show(offer(idle = Idle.UNKNOWN, confirmation = exception))
        tag("server-preview").assertIsNotEnabled()
        tap("server-offer")
        tag("server-wait").assertDoesNotExist()
        tap("server-update")
        text(exception)
        tag("server-dismiss").assertIsFocused()
        tap("server-dismiss")
        assertEquals(listOf(ServerCommand.OPEN), panel.calls)
        tap("server-update")
        val click =
            tag("server-anyway").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnUiThread {
            assertTrue(click())
            assertTrue(click())
        }
        assertEquals(listOf(ServerCommand.OPEN, ServerCommand.ANYWAY), panel.calls)
    }

    @Test
    fun installFromTheRowKeepsProgressAcrossRotationAndLeaving() = runTest {
        val panel = machine(missing, offer(ServerStatus.NOT_INSTALLED, Idle.UNKNOWN))
        tag("server-offer-m").assertTextEquals("Install the server on office").performClick()
        tag("server-install").assertDoesNotExist()
        assertEquals(listOf(ServerCommand.INSTALL), panel.calls)
        panel.report(Progress(Operation.INSTALL, Step.DOWNLOAD, canCancel = true))
        tag("server-dialog").assertDoesNotExist()
        tag("server-offer-m").assertDoesNotExist()
        text("Installing Whaleshark")
        text("Downloading")
        card()
        tag("connect").assertDoesNotExist()
        tag("server-step")
            .assertTextEquals("Downloading, running")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        text("Keep the app open until it is done.")
        text("Verifying the download")
        RuntimeEnvironment.setQualifiers("w840dp-h450dp")
        compose.activityRule.scenario.recreate()
        awaitTag("server-step")
        RuntimeEnvironment.setQualifiers("w400dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("server-step")
        tap("server-cancel")
        assertEquals(ServerCommand.CANCEL, panel.calls.last())
        panel.report(Progress(Operation.INSTALL, Step.INSTALL))
        tag("server-cancel").assertDoesNotExist()
        panel.report(Progress(Operation.INSTALL, result = Outcome.Installed(null)))
        text("Whaleshark is on office. Connecting…")
        panel.report(Progress())
        tag("server-progress").assertDoesNotExist()
        compose.onNodeWithText("Connecting…", substring = true).assertDoesNotExist()
        assertEquals(1, panel.calls.count { it == ServerCommand.INSTALL })
    }

    @Test
    fun theSessionsPageShowsTheInstallOfAnAddedConnection() = runTest {
        val panel = machine(missing, offer(ServerStatus.NOT_INSTALLED), menu = false)
        compose.runOnIdle { app.start.finish() }
        tag("install-m").assertDoesNotExist()
        panel.report(Progress(Operation.INSTALL, Step.DOWNLOAD, canCancel = true))
        text("Installing Whaleshark on office")
        text("Downloading")
        tap("server-cancel-m")
        assertEquals(listOf(ServerCommand.CANCEL), panel.calls)
        panel.report(Progress(Operation.INSTALL), ServerFailure("No space", step = Step.UNPACK))
        text("No space")
        tag("server-offer-m").assertTextEquals("Try again on office").performClick()
        assertEquals(ServerCommand.INSTALL, panel.calls.last())
        panel.report(Progress())
        tag("install-m").assertDoesNotExist()
        panel.display =
            panel.display.copy(
                adding = true,
                offer = offer(ServerStatus.MISSING_TOOLS, message = "office needs tar."),
            )
        text("office needs tar.")
        tag("server-offer-m").assertDoesNotExist()
    }

    @Test
    fun whatAnInstallDownloadsIsOnePressAway() = runTest {
        machine(missing, offer(ServerStatus.NOT_INSTALLED))
        card()
        tag("server-offer").assertExists()
        compose.onNodeWithText("~/.local", substring = true).assertDoesNotExist()
        compose.onNodeWithText("arm64", substring = true).assertDoesNotExist()
        tap("server-details")
        text("Server 2.0.0 for arm64, 120 KB to download.")
        text("~/.local/share/whaleshark/server")
        text("It starts with the computer.")
        assertControls()
    }

    @Test
    fun connectedInstallHoldsAndFailuresNeedANewConfirmation() = runTest {
        val panel = machine(initial = offer(ServerStatus.NOT_INSTALLED, Idle.BUSY, replaces = true))
        card()
        tap("server-offer")
        text("Whaleshark is already set up on office.")
        tag("server-dismiss").assertIsFocused()
        tag("server-install").assertIsNotEnabled().assertTextEquals("Replace")
        text("A session is working on office. Update when it finishes.")
        panel.idle(Idle.UNKNOWN)
        tag("server-install").assertIsNotEnabled()
        text("The app cannot tell whether office is idle.")
        panel.idle(Idle.IDLE)
        tap("server-install")
        val progress = Progress(Operation.INSTALL, Step.INSTALL)
        panel.report(
            progress,
            ServerFailure("Lost channel", step = Step.INSTALL, exit = 255, unknown = true),
        )
        tag("server-dialog").assertDoesNotExist()
        tag("server-error").assertTextEquals("Lost channel")
        panel.report(progress, ServerFailure("No channel", step = Step.INSTALL, launched = false))
        text("Installing, did not start")
        val lines = (1..19).joinToString("\n") { "line $it" } + "\n[U+202E]"
        val diagnostic = "install failed\n" + lines.padEnd(3985, 'a')
        assertEquals(4000, diagnostic.length)
        panel.report(progress, ServerFailure(diagnostic, step = Step.INSTALL, exit = 5))
        tag("server-error").assertTextEquals(diagnostic)
        tap("server-error-copy")
        assertEquals(diagnostic, clipboard())
        tag("server-offer").assertTextEquals("Try again")
        tap("server-offer")
        tag("server-install").assertExists()
        assertEquals(1, panel.calls.count { it == ServerCommand.INSTALL })
        tap("server-install")
        tag("server-dialog").assertDoesNotExist()
        assertEquals(2, panel.calls.count { it == ServerCommand.INSTALL })
    }

    private fun clipboard() =
        app.getSystemService(ClipboardManager::class.java)
            .primaryClip!!
            .getItemAt(0)
            .text
            .toString()

    @Test
    fun waitCanBeWokenOnlyWhileIdleAndCancelledThroughTheLastCheck() = runTest {
        val panel = machine(initial = offer(idle = Idle.BUSY))
        card()
        tap("server-offer")
        tag("server-update").assertIsNotEnabled()
        text("no session has worked for 60 seconds")
        compose.onNodeWithText("usually goes in", substring = true).assertDoesNotExist()
        panel.idle(Idle.UNKNOWN)
        tag("server-update").assertIsNotEnabled()
        tag("server-anyway").assertDoesNotExist()
        tap("server-wait")
        val waiting = Progress(Operation.UPDATE, waiting = true, canCancel = true)
        panel.report(waiting)
        text("Update waiting for idle")
        text("The update waits while Whaleshark is open and connected to office.")
        tap("server-done")
        tag("server-preview").assertIsNotEnabled()
        tag("server-now").assertIsNotEnabled()
        panel.idle(Idle.IDLE)
        tap("server-now")
        assertEquals(listOf(ServerCommand.OPEN, ServerCommand.WAIT, ServerCommand.NOW), panel.calls)
        panel.report(waiting.copy(waiting = false))
        tag("server-cancel").assertIsEnabled()
        tag("server-now").assertDoesNotExist()
        panel.report(waiting.copy(waiting = false, step = Step.PROBE))
        tap("server-cancel")
        assertEquals(ServerCommand.CANCEL, panel.calls.last())
        panel.report(Progress(Operation.UPDATE, Step.INSTALL))
        tag("server-cancel").assertDoesNotExist()
        panel.report(waiting)
        tap("back")
        tap("back")
        tap("side-sheet-open")
        tag("server-now-m").assertTextEquals("Update now on office")
        tag("server-cancel-m").assertTextEquals("Cancel update on office")
        panel.report(Progress())
        tag("server-cancel-m").assertDoesNotExist()
    }

    @Test
    fun signInRetryNeverBypassesIdleOrAllowsTheOldServerException() = runTest {
        val panel = machine(initial = offer(idle = Idle.BUSY))
        card()
        val message = "office needs you to sign in to finish the update."
        panel.report(
            Progress(Operation.UPDATE),
            ServerFailure(message, NeedsPersonReason.SignInNeeded),
        )
        text(message)
        tag("server-now").assertIsNotEnabled()
        tag("server-offer").assertDoesNotExist()
        panel.show(offer(confirmation = exception))
        tag("server-now").assertIsNotEnabled()
        tag("server-anyway").assertDoesNotExist()
        panel.show(offer())
        tap("server-now")
        assertEquals(listOf(ServerCommand.OPEN, ServerCommand.NOW), panel.calls)
    }

    @Test
    fun rollbackReviewsTheActualPlanAndDiscardsChangedBackupOrAttempt() = runTest {
        val panel = machine()
        card()
        val plan = Preview("1.0.1", "0.8.0", "20261202T110530Z")
        tap("server-preview")
        assertEquals(ServerCommand.PREVIEW, panel.calls.last())
        panel.preview(plan)
        text("Roll back office from 1.0.1 to 0.8.0?")
        text(
            "Restoring the backup from 2026-12-02 11:05:30 UTC loses later changes from the restored database. The newer database is kept beside it."
        )
        tag("server-dismiss").assertIsFocused()
        panel.idle(Idle.BUSY)
        tag("server-rollback").assertIsNotEnabled()
        panel.idle(Idle.UNKNOWN)
        tag("server-rollback").assertIsNotEnabled()
        panel.idle(Idle.IDLE)
        val stale =
            tag("server-rollback").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnUiThread {
            panel.preview(plan.copy(restoresBackupFrom = "20261202T110531Z"))
            stale()
        }
        tag("server-rollback").assertDoesNotExist()
        panel.onCall = {
            if (it == ServerCommand.PREVIEW) panel.report(Progress(Operation.PREVIEW))
        }
        tap("server-preview")
        panel.preview(plan.copy())
        tag("server-rollback").assertExists()
        panel.display = panel.display.copy(attempt = Any())
        tag("server-rollback").assertDoesNotExist()
        tap("server-preview")
        panel.preview(plan.copy(restoresBackupFrom = null))
        compose.onNodeWithText("Restoring the backup", substring = true).assertDoesNotExist()
        tap("server-dismiss")
        assertFalse(ServerCommand.ROLLBACK in panel.calls)
        tap("server-preview")
        panel.preview(plan)
        tap("server-rollback")
        assertEquals(1, panel.calls.count { it == ServerCommand.ROLLBACK })
        val change =
            Rollback(
                "1.0.1",
                "0.8.0",
                plan.restoresBackupFrom,
                "server.db.rolled-back-20261202T110532Z",
            )
        panel.report(
            Progress(Operation.ROLLBACK),
            ServerFailure("Restart failed", step = Step.ROLLBACK, exit = 1, change = change),
        )
        text("Restart failed")
        text(change.message)
    }

    @Test
    fun previewMustReturnANewMatchingPlanOnTheSameAttempt() = runTest {
        val panel = machine()
        card()
        val plan = Preview("1.0.1", "0.8.0", null)
        tap("server-preview")
        panel.show(checkNotNull(panel.display.offer).copy(plan = plan))
        panel.report(Progress(Operation.PREVIEW, result = Outcome.Reviewed(plan.copy())))
        tag("server-rollback").assertDoesNotExist()
        tap("server-done")
        panel.report(Progress(Operation.UPDATE, result = Outcome.Cancelled))
        panel.preview(plan)
        tap("server-preview")
        tag("server-rollback").assertDoesNotExist()
        tap("server-done")
        panel.show(offer())
        tap("server-preview")
        panel.display = panel.display.copy(attempt = Any())
        panel.preview(plan)
        tag("server-rollback").assertDoesNotExist()
        assertFalse(ServerCommand.ROLLBACK in panel.calls)
    }

    @Test
    fun failedPreviewCannotBeConfirmed() = runTest {
        val panel = machine()
        card()
        tap("server-preview")
        val noBackup = "No matching backup is kept, so the older server cannot open the database."
        panel.report(
            Progress(Operation.PREVIEW),
            ServerFailure(noBackup, step = Step.PREVIEW, exit = 10),
        )
        text(noBackup)
        tag("server-rollback").assertDoesNotExist()
        panel.report(
            Progress(Operation.PREVIEW),
            ServerFailure("The data folder is locked.", step = Step.PREVIEW, exit = 3),
        )
        text("The data folder is locked.")
        tag("server-rollback").assertDoesNotExist()
        tap("server-done")
        panel.show(offer().copy(canRollback = false))
        tag("server-preview").assertIsNotEnabled()
    }

    @Test
    fun lingeringIsExplicitAndOnlyTheAdministratorMessageOffersTheCommand() = runTest {
        val panel = machine()
        card()
        tag("server-linger").assertDoesNotExist()
        panel.show(offer(linger = "unknown"))
        text("may stop when you log out")
        tag("server-linger").assertDoesNotExist()
        panel.show(offer(linger = "no"))
        text("The server stops when you log out of office.")
        assertEquals(listOf(ServerCommand.OPEN), panel.calls)
        tap("server-linger")
        assertEquals(ServerCommand.LINGER, panel.calls.last())
        panel.report(
            Progress(Operation.LINGER),
            ServerFailure("Sign-in failed", step = Step.LINGER),
        )
        tag("server-command").assertDoesNotExist()
        panel.report(Progress(Operation.LINGER), ServerFailure(admin, step = Step.LINGER, exit = 1))
        text("replace <user> with your username")
        tap("server-command")
        assertEquals("sudo loginctl enable-linger <user>", clipboard())
        tap("server-check")
        assertEquals(
            listOf(ServerCommand.OPEN, ServerCommand.LINGER, ServerCommand.CHECK),
            panel.calls,
        )
    }

    @Test
    fun unchangedWordingCannotCarryAConfirmationAcrossOffersOrAttempts() = runTest {
        val panel = machine(old, offer(confirmation = exception))
        tap("server-offer-m")
        tap("server-update")
        val stale =
            tag("server-anyway").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnUiThread {
            panel.show(offer(confirmation = exception))
            stale()
        }
        tag("server-dialog").assertDoesNotExist()
        tap("server-offer-m")
        tap("server-update")
        panel.display = panel.display.copy(attempt = Any())
        tag("server-dialog").assertDoesNotExist()
        assertTrue(panel.calls.isEmpty())
    }

    @Test
    fun aRemovedMachineAndALocalAddressWithoutPermissionHaveNoConfirmation() = runTest {
        val panel = machine(missing, offer(ServerStatus.NOT_INSTALLED, replaces = true))
        tap("server-offer-m")
        tag("server-install").assertExists()
        val file = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
        val entry = shell.machines.value!!.single().entry
        file.write(listOf(entry.copy(addresses = listOf(Address("192.168.1.2", 22)))))
        shell.load()
        assertTrue(panel.closed)
        tag("server-dialog").assertDoesNotExist()
        tag("server-offer-m").assertDoesNotExist()
        tag("fix-m").assertExists()
        tap("open-m")
        tag("server").assertDoesNotExist()
        tag("connect").assertExists()
        tag("configure").assertExists()
        assertTrue(panel.calls.isEmpty())
    }

    @Test
    fun promptsBelongToPersonAttemptsAndAppearAboveSetup() = runTest {
        val panel = machine(missing, offer(ServerStatus.NOT_INSTALLED))
        val trust =
            Prompt.Trust(
                HostKeyQuestion(
                    "office",
                    "office",
                    Address("work.example", 22),
                    "ssh-ed25519",
                    "SHA256:first",
                ),
                kotlinx.coroutines.CompletableDeferred(),
            )
        val answer =
            Prompt.Answer(
                SignInQuestion("office", "Question", false, null),
                kotlinx.coroutines.CompletableDeferred(),
            )
        panel.onCall = {
            when (it) {
                ServerCommand.CHECK -> shell.prompts.pending.value = listOf(trust)
                ServerCommand.INSTALL -> {
                    panel.report(Progress(Operation.INSTALL))
                    shell.prompts.pending.value = listOf(answer)
                }
                else -> Unit
            }
        }
        card()
        tag("trust").assertDoesNotExist()
        tap("server-check")
        tap("trust")
        assertTrue(trust.reply.await())
        shell.prompts.dismiss(trust)
        tap("server-offer")
        tag("server-dialog").assertDoesNotExist()
        text("Checking free space")
        tag("server-step").assertDoesNotExist()
        tag("answer").assertIsDisplayed()
        tap("cancel")
        assertNull(answer.reply.await())
        shell.prompts.dismiss(answer)
        panel.report(Progress(Operation.UPDATE, waiting = true, canCancel = true))
        tag("trust").assertDoesNotExist()
        tag("answer").assertDoesNotExist()
    }

    @Test
    fun aRealAutomaticProbeNeverPromptsAndThePersonCanCheckAgain() {
        openSavedMachine()
        tap("side-sheet-open")
        card()
        compose.waitUntil(10000) {
            shell.machines.value!!.single().setup!!.progress.value.result is Outcome.Failure
        }
        tag("trust").assertDoesNotExist()
        text("Needs you · unknown host key")
        tap("server-check")
        awaitTag("trust")
        tap("cancel")
    }

    @Test
    fun awakeFollowsTheVisibleStepAndRestoresTheOriginalViewSetting() = runTest {
        val panel = machine()
        card()
        val secure = android.view.WindowManager.LayoutParams.FLAG_SECURE
        compose.runOnUiThread { compose.activity.window.addFlags(secure) }
        tap("server-offer")
        tap("server-wait")
        val dialog =
            org.robolectric.shadows.ShadowDialog.getLatestDialog()
                as androidx.activity.ComponentDialog
        fun views(view: android.view.View): List<android.view.View> = buildList {
            add(view)
            if (view is android.view.ViewGroup)
                for (i in 0 until view.childCount) addAll(views(view.getChildAt(i)))
        }
        val window = checkNotNull(dialog.window)
        assertEquals(secure, window.attributes.flags and secure)
        panel.report(Progress(Operation.UPDATE))
        compose.runOnIdle { assertFalse(views(window.decorView).any { it.keepScreenOn }) }
        val running = Progress(Operation.UPDATE, Step.VERIFY)
        panel.report(running)
        awaitTag("server-step")
        val view = compose.runOnIdle { views(window.decorView).single { it.keepScreenOn } }
        panel.report(Progress(Operation.UPDATE, waiting = true, canCancel = true))
        compose.runOnIdle {
            assertFalse(view.keepScreenOn)
            assertEquals(secure, window.attributes.flags and secure)
            view.keepScreenOn = true
        }
        panel.report(running)
        awaitTag("server-step")
        panel.report(Progress(Operation.UPDATE, result = Outcome.Installed("2.0.0")))
        compose.runOnIdle {
            assertTrue(view.keepScreenOn)
            view.keepScreenOn = false
        }
        panel.report(running)
        awaitTag("server-step")
        compose.runOnUiThread { dialog.onBackPressedDispatcher.onBackPressed() }
        tag("server-leave").assertExists()
        compose.runOnIdle { assertFalse(views(window.decorView).any { it.keepScreenOn }) }
        tap("server-leave")
        compose.runOnIdle {
            assertFalse(view.keepScreenOn)
            assertEquals(secure, window.attributes.flags and secure)
        }
        assertEquals(listOf(ServerCommand.OPEN, ServerCommand.WAIT), panel.calls)
    }

    @Test
    fun twoMachinesKeepSeparateRunsAndRemovingOneDropsItsDialog() = runTest {
        val first = machine(missing, offer(ServerStatus.NOT_INSTALLED))
        val second =
            ScriptedPanel(
                missing,
                offer(ServerStatus.NOT_INSTALLED, replaces = true),
                "2.0.0",
            )
        app.panels["second"] = second
        val file = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
        val entry = shell.machines.value!!.single().entry
        file.write(
            listOf(
                entry,
                MachineEntry("second", "work", "sam", listOf(Address("work2.example", 22))),
            )
        )
        shell.load()
        tap("server-offer-m")
        first.report(Progress(Operation.INSTALL, Step.DOWNLOAD))
        tag("server-offer-second").assertTextEquals("Install the server on work").performClick()
        text("Whaleshark is already set up on work.")
        val stale =
            tag("server-install").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnUiThread {
            shell.machines.value = shell.machines.value!!.filter { it.entry == entry }
            assertTrue(stale())
        }
        tag("server-dialog").assertDoesNotExist()
        assertEquals(listOf(ServerCommand.INSTALL), first.calls)
        assertTrue(second.calls.isEmpty())
        text("Downloading")
    }

    @Test
    fun savedActivityStateCannotRecreateConsent() = runTest {
        val panel = machine(old, offer(confirmation = exception))
        tap("server-offer-m")
        tap("server-update")
        tag("server-anyway").assertExists()
        val state = android.os.Bundle()
        compose.runOnIdle {
            androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
                .callActivityOnSaveInstanceState(compose.activity, state)
        }
        compose.activityRule.scenario.close()
        val restored =
            org.robolectric.Robolectric.buildActivity(MainActivity::class.java).setup(state)
        try {
            awaitTag("server-offer-m")
            tag("server-dialog").assertDoesNotExist()
            assertTrue(panel.calls.isEmpty())
        } finally {
            restored.pause().stop().destroy()
        }
    }

    @Test
    fun cancelFollowsTheSameWaitIntoItsLastCheck() = runTest {
        val panel = machine()
        card()
        panel.report(Progress(Operation.UPDATE, waiting = true, canCancel = true))
        val cancel =
            tag("server-cancel").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnUiThread {
            panel.report(Progress(Operation.UPDATE, step = Step.PROBE, canCancel = true))
            assertTrue(cancel())
            panel.report(Progress(Operation.UPDATE, step = Step.INSTALL))
            assertTrue(cancel())
        }
        assertEquals(listOf(ServerCommand.OPEN, ServerCommand.CANCEL), panel.calls)
    }

    @Test
    fun markedMachineNameStillOffersTheLiteralLingerCommand() = runTest {
        val panel = machine(missing, offer(linger = "no"))
        val machine = shell.machines.value!!.single()
        shell.machines.value = listOf(machine.copy(name = "off\u200bice"))
        card()
        val message = admin.replace("office", "off[U+200B]ice")
        panel.report(
            Progress(Operation.LINGER),
            ServerFailure(message, step = Step.LINGER, exit = 1),
        )
        text(message)
        tap("server-command")
        assertEquals("sudo loginctl enable-linger <user>", clipboard())
        panel.report(
            Progress(Operation.LINGER),
            ServerFailure("other $message", step = Step.LINGER, exit = 1),
        )
        tag("server-command").assertDoesNotExist()
    }

    @Test
    fun duplicateLingerAndWakeTapsAreConsumedBeforeProgressArrives() = runTest {
        val panel = machine(initial = offer(linger = "no"))
        card()
        fun twice(name: String) {
            val click = tag(name).fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
            compose.runOnUiThread {
                assertTrue(click())
                assertTrue(click())
            }
            tag(name).assertIsNotEnabled()
        }
        twice("server-linger")
        panel.report(Progress(Operation.UPDATE, waiting = true, canCancel = true))
        twice("server-now")
        assertEquals(
            listOf(ServerCommand.OPEN, ServerCommand.LINGER, ServerCommand.NOW),
            panel.calls,
        )
        tag("server-cancel").assertIsEnabled()
        panel.report(Progress(Operation.UPDATE, step = Step.PROBE, canCancel = true))
        tag("server-now").assertDoesNotExist()
        panel.report(Progress(Operation.UPDATE, waiting = true, canCancel = true))
        tag("server-now").assertIsEnabled()
    }

    @Test
    fun rowsAndCardsHideActionsWhileBusyOrWithoutAValidOffer() = runTest {
        val panel = machine()
        tag("server-offer-m").assertDoesNotExist()
        panel.link.value = missing
        panel.show(null)
        panel.report(Progress(Operation.PROBE), ServerFailure("Could not check the computer."))
        tag("server-offer-m").assertDoesNotExist()
        panel.show(offer())
        panel.report(Progress(Operation.UPDATE, Step.DOWNLOAD))
        tag("server-offer-m").assertDoesNotExist()
        card()
        tag("server-offer").assertDoesNotExist()
    }

    @Test
    fun consentExpiresOnEachChangeEvenWhenTheProbeFactsStayTheSame() = runTest {
        val panel = machine(old, offer(confirmation = exception))
        val before = panel.display
        val original = checkNotNull(before.offer)
        for (changed in
            listOf(
                before.copy(offer = original.copy(status = ServerStatus.CURRENT)),
                before.copy(offer = original.copy(confirmation = "Different warning")),
                before.copy(release = "2.0.1"),
                before.copy(progress = Progress(Operation.PROBE)),
            )) {
            panel.display = before
            tap("server-offer-m")
            tap("server-update")
            tag("server-anyway").assertExists()
            panel.display = changed
            tag("server-dialog").assertDoesNotExist()
        }
        assertTrue(panel.calls.isEmpty())
    }

    private fun TestScope.setup(initial: ServerOffer): ScriptedPanel {
        val panel = machine(missing, initial, menu = false)
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tap("start-next")
        return panel
    }

    @Test
    fun setupInstallsWithOnePressAndGoesOnByItself() = runTest {
        val panel = setup(offer(ServerStatus.NOT_INSTALLED, Idle.UNKNOWN))
        text("Put Whaleshark on your computer")
        compose.onNodeWithText("arm64", substring = true).assertDoesNotExist()
        tag("start-install").assertTextEquals("Install").performClick()
        assertEquals(listOf(ServerCommand.INSTALL), panel.calls)
        panel.report(Progress(Operation.INSTALL, Step.DOWNLOAD, canCancel = true))
        tag("server-step").assertTextEquals("Downloading, running")
        tag("start-install").assertIsNotEnabled()
        tag("start-later").assertExists()
        tap("server-cancel")
        assertEquals(ServerCommand.CANCEL, panel.calls.last())
        tag("server-dialog").assertDoesNotExist()
        panel.report(Progress(Operation.INSTALL), ServerFailure("No space", step = Step.UNPACK))
        text("No space")
        tag("start-install").assertTextEquals("Try again").performClick()
        assertEquals(2, panel.calls.count { it == ServerCommand.INSTALL })
        panel.report(Progress(Operation.INSTALL, result = Outcome.Installed("2.0.0")))
        text("It is on office. Connecting…")
        panel.link.value = MachineState.Connecting(person = false, starting = true)
        tag("start-install").assertExists()
        panel.link.value = connectedServer
        panel.report(Progress())
        text("Check your agents")
        tag("start-install").assertDoesNotExist()
    }

    @Test
    fun setupAsksOnlyBeforeItReplacesAServer() = runTest {
        val panel = setup(offer(ServerStatus.NOT_INSTALLED, replaces = true))
        tap("start-install")
        text("Whaleshark is already set up on office.")
        tap("cancel")
        assertTrue(panel.calls.isEmpty())
        tap("start-install")
        tap("confirm")
        assertEquals(listOf(ServerCommand.INSTALL), panel.calls)
    }
}
