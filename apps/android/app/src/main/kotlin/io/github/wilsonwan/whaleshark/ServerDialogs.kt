package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlin.time.Duration
import kotlinx.coroutines.delay

private enum class ServerPage {
    CONFIRM,
    PREVIEW,
    ROLLBACK,
    PROGRESS,
    LEAVE,
}

private class OpenDialog(
    val panel: ServerPanel,
    val page: ServerPage,
    val shown: ServerView? = null,
) {
    var ran = false
}

internal class ServerDialogs {
    private var open by mutableStateOf<OpenDialog?>(null)

    fun confirm(panel: ServerPanel, shown: ServerView) {
        if (panel.current() != shown || shown.busy) return
        if (shown.offer?.replaces == true && !shown.repair)
            open = OpenDialog(panel, ServerPage.CONFIRM, shown)
        else panel.sendIfCurrent(ServerCommand.INSTALL, shown)
    }

    fun preview(panel: ServerPanel, shown: ServerView) {
        if (open != null || shown.busy) return
        if (panel.sendIfCurrent(ServerCommand.PREVIEW, shown))
            open = OpenDialog(panel, ServerPage.PREVIEW, shown)
    }

    @Composable
    fun Show(shell: Shell, machines: List<Machine>) {
        val dialog = open ?: return
        val panel = dialog.panel
        val machine = machines.find { it.server === panel }
        if (machine == null) {
            SideEffect { if (open === dialog) open = null }
            return
        }
        val view = panel.view()
        val name = machine.name
        val shown = dialog.shown
        val running = view.running && !view.progress.waiting
        fun move(page: ServerPage?, review: ServerView? = null) {
            if (open === dialog) open = page?.let { OpenDialog(panel, it, review) }
        }
        fun back() {
            when (dialog.page) {
                ServerPage.LEAVE -> move(ServerPage.PROGRESS)
                ServerPage.PROGRESS,
                ServerPage.PREVIEW -> move(if (running) ServerPage.LEAVE else null)
                else -> move(null)
            }
        }
        fun start(command: ServerCommand) {
            if (shell.machines.value.orEmpty().none { it.server === panel }) return
            if (open !== dialog || view.busy || shown == null || !shown.sameOffer(view)) return
            if (panel.sendIfCurrent(command, view))
                move(ServerPage.PROGRESS.takeUnless { command == ServerCommand.INSTALL }, view)
        }
        val reviewed = view.progress.result as? Outcome.Reviewed
        if (
            dialog.page == ServerPage.PREVIEW &&
                reviewed != null &&
                view.refreshFailure == null &&
                reviewed.plan === view.offer?.plan &&
                reviewed.plan !== shown?.offer?.plan &&
                view.attempt === shown?.attempt &&
                view.offer.canRollback
        ) {
            SideEffect { move(ServerPage.ROLLBACK, view) }
        }
        if (
            dialog.page == ServerPage.PROGRESS &&
                view.progress.action == Operation.ROLLBACK &&
                view.failure != null &&
                shown?.offer?.plan != null &&
                shown.sameOffer(view) &&
                shown.progress !== view.progress
        ) {
            SideEffect { move(ServerPage.ROLLBACK, view) }
        }
        val over = view.progress.action == null
        if (dialog.page == ServerPage.LEAVE && !running)
            SideEffect { move(ServerPage.PROGRESS.takeUnless { over }) }
        if (dialog.page == ServerPage.PROGRESS)
            SideEffect { if (!over) dialog.ran = true else if (dialog.ran) move(null) }
        val confirming = dialog.page in listOf(ServerPage.CONFIRM, ServerPage.ROLLBACK)
        if (confirming && (shown?.sameOffer(view) != true || view.busy)) {
            SideEffect { move(null) }
            return
        }
        CoverConversation()
        Dialog(
            onDismissRequest = ::back,
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            Surface(Modifier.fillMaxSize().testTag("server-dialog")) {
                key(dialog.page) {
                    Column(
                        Modifier.safeDrawingPadding()
                            .verticalScroll(rememberScrollState())
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("Server · $name", style = MaterialTheme.typography.titleLarge)
                        when (dialog.page) {
                            ServerPage.CONFIRM ->
                                ReplaceConfirmation(machine, view, ::back) {
                                    start(ServerCommand.INSTALL)
                                }
                            ServerPage.ROLLBACK -> {
                                view.failure?.let { Text(it.message) }
                                RollbackConfirmation(name, checkNotNull(view.offer), ::back) {
                                    start(ServerCommand.ROLLBACK)
                                }
                            }
                            ServerPage.LEAVE -> {
                                Text("Leave? The setup goes on while Whaleshark stays open.")
                                CancelFirst(::back)
                                Action("Leave", "server-leave") { move(null) }
                            }
                            ServerPage.PREVIEW,
                            ServerPage.PROGRESS -> {
                                RunDetails(machine, view, running, ::back)
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun RunDetails(
        machine: Machine,
        view: ServerView,
        running: Boolean,
        back: () -> Unit,
    ) {
        val step = view.progress.step
        if (running) {
            if (step != null) KeepAwake()
            if (step != null) CurrentStep(step)
            Text("Keep Whaleshark open until this finishes.")
        }
        ServerReport(machine.name, view, showingStep = step != null)
        Action(if (running) "Back" else "Done", "server-done", look = Look.FILLED, onClick = back)
    }
}

@Composable
private fun CancelFirst(cancel: () -> Unit) {
    val focus = remember { FocusRequester() }
    Box(Modifier.focusRequester(focus).focusProperties { canFocus = true }) {
        Action("Cancel", "server-dismiss", onClick = cancel)
    }
    LaunchedEffect(focus) { focus.requestFocus() }
}

@Composable
private fun ReplaceConfirmation(
    machine: Machine,
    view: ServerView,
    back: () -> Unit,
    replace: () -> Unit,
) {
    val offer = checkNotNull(view.offer)
    val name = machine.name
    Text(replaceQuestion(name))
    val needsIdle = machine.state() is MachineState.Connected
    if (needsIdle) IdleHold(name, offer.idle)
    InstallDetails(view)
    CancelFirst(back)
    Action(
        "Replace",
        "server-install",
        enabled = !needsIdle || offer.idle == Idle.IDLE,
        look = Look.FILLED,
        onClick = replace,
    )
}

internal fun replaceQuestion(name: String) =
    "Whaleshark is already set up on $name. Put this app's version in its place? " +
        "Folders and sessions stay."

/** What an install downloads and where it goes, closed until the person asks. */
@Composable
internal fun InstallDetails(view: ServerView) {
    val facts = view.offer?.facts ?: return
    var open by rememberSaveable { mutableStateOf(false) }
    DetailsToggle("Details", "server-details", open) { open = !open }
    if (!open) return
    val made = listOfNotNull(view.release, facts.cpu?.name?.lowercase()?.let { "for $it" })
    val size = facts.size?.let { ", ${fileSize(it.toLong())} to download" }.orEmpty()
    Text("Server ${made.joinToString(" ")}$size.")
    Text(
        "It usually goes in ~/.local/share/whaleshark/server, and its data stays in ~/.whaleshark. It starts with the computer."
    )
}

@Composable
private fun RollbackConfirmation(
    name: String,
    offer: ServerOffer,
    back: () -> Unit,
    rollback: () -> Unit,
) {
    val plan = checkNotNull(offer.plan)
    Text(
        "Roll back $name from ${plan.from} to ${plan.to}? If the service is installed, the server will try to stop and restart it."
    )
    plan.restoresBackupFrom?.let {
        val made = LocalDateTime.parse(it, DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss'Z'"))
        val time = rememberTimeWords().dated(made.toInstant(ZoneOffset.UTC).toEpochMilli())
        Text(
            "Restoring the backup from $time loses later changes from the restored database. The newer database is kept beside it."
        )
    }
    IdleHold(name, offer.idleToRollBack)
    CancelFirst(back)
    Action(
        "Roll back",
        "server-rollback",
        enabled = offer.canRollback && offer.idleToRollBack == Idle.IDLE,
        onClick = rollback,
    )
}

@Composable
internal fun KeepAwake(longest: Duration) {
    var awake by remember { mutableStateOf(true) }
    LaunchedEffect(longest) {
        delay(longest)
        awake = false
    }
    if (awake) KeepAwake()
}

@Composable
internal fun KeepAwake() {
    val view = LocalView.current
    DisposableEffect(view) {
        val previous = view.keepScreenOn
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = previous }
    }
}

internal val Step.title: String
    get() =
        when (this) {
            Step.PROBE -> "Checking the computer"
            Step.SPACE -> "Checking free space"
            Step.DOWNLOAD -> "Downloading"
            Step.VERIFY -> "Verifying the download"
            Step.UNPACK -> "Unpacking"
            Step.INSTALL -> "Installing"
            Step.CLEANUP -> "Cleaning up"
            Step.PREVIEW -> "Checking the previous version"
            Step.ROLLBACK -> "Rolling back"
            Step.LINGER -> "Setting the server to keep running"
            Step.HAND_OVER -> "Leaving the update to the computer"
            Step.UPDATE -> "Changing the update"
        }

private val installSteps =
    listOf(Step.SPACE, Step.DOWNLOAD, Step.VERIFY, Step.UNPACK, Step.INSTALL, Step.CLEANUP)

@Composable
internal fun CurrentStep(step: Step) =
    Text(
        "${step.title}, running",
        Modifier.testTag("server-step").semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.titleMedium,
    )

/** The steps of an install or an update: those that are done, the one that runs, those to come. */
@Composable
internal fun InstallSteps(current: Step?) {
    if (current != null && current !in installSteps) CurrentStep(current)
    val at = installSteps.indexOf(current)
    val colors = MaterialTheme.colorScheme
    for ((index, step) in installSteps.withIndex()) Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(20.dp), Alignment.Center) {
            if (index == at) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            else if (index < at)
                Icon(LineIcons.check, "Done", Modifier.size(18.dp), tint = colors.primary)
        }
        if (index == at) CurrentStep(step)
        else
            Text(
                step.title,
                color = if (index < at) colors.onSurface else colors.onSurfaceVariant,
            )
    }
}
