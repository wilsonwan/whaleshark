package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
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
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

private enum class ServerPage {
    CONFIRM,
    ANYWAY,
    PREVIEW,
    ROLLBACK,
    PROGRESS,
    LEAVE,
}

private class OpenDialog(
    val panel: ServerPanel,
    val page: ServerPage,
    val shown: ServerView? = null,
)

internal class ServerDialogs {
    private var open by mutableStateOf<OpenDialog?>(null)

    fun confirm(panel: ServerPanel, shown: ServerView) {
        if (panel.current() == shown && !shown.busy)
            open = OpenDialog(panel, ServerPage.CONFIRM, shown)
    }

    fun preview(panel: ServerPanel, shown: ServerView) {
        if (open != null || shown.busy) return
        if (panel.sendIfCurrent(ServerCommand.PREVIEW, shown))
            open = OpenDialog(panel, ServerPage.PREVIEW, shown)
    }

    fun progress(panel: ServerPanel) {
        open = OpenDialog(panel, ServerPage.PROGRESS)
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
                ServerPage.ANYWAY -> move(ServerPage.CONFIRM, shown)
                ServerPage.LEAVE -> move(ServerPage.PROGRESS)
                ServerPage.PROGRESS,
                ServerPage.PREVIEW -> move(if (running) ServerPage.LEAVE else null)
                else -> move(null)
            }
        }
        fun start(command: ServerCommand) {
            if (shell.machines.value.orEmpty().none { it.server === panel }) return
            if (open !== dialog || view.busy || shown == null || !shown.sameOffer(view)) return
            if (panel.sendIfCurrent(command, view)) move(ServerPage.PROGRESS)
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
        if (dialog.page == ServerPage.LEAVE && !running) SideEffect { move(ServerPage.PROGRESS) }
        val confirming =
            dialog.page in listOf(ServerPage.CONFIRM, ServerPage.ANYWAY, ServerPage.ROLLBACK)
        if (confirming && (shown?.sameOffer(view) != true || view.busy)) {
            SideEffect { move(null) }
            return
        }
        CoverConversation()
        key(dialog.page == ServerPage.ANYWAY) {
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
                                    InstallConfirmation(machine, view, ::back, ::start) {
                                        move(ServerPage.ANYWAY, shown)
                                    }
                                ServerPage.ANYWAY -> {
                                    Text(checkNotNull(view.offer?.confirmation))
                                    CancelFirst(::back)
                                    Action("Update anyway", "server-anyway") {
                                        start(ServerCommand.ANYWAY)
                                    }
                                }
                                ServerPage.ROLLBACK ->
                                    RollbackConfirmation(name, checkNotNull(view.offer), ::back) {
                                        start(ServerCommand.ROLLBACK)
                                    }
                                ServerPage.LEAVE -> {
                                    Text("Leave? The setup goes on while Whaleshark stays open.")
                                    CancelFirst(::back)
                                    Action("Leave", "server-leave") { move(null) }
                                }
                                ServerPage.PREVIEW,
                                ServerPage.PROGRESS -> {
                                    RunDetails(machine, panel, view, running, ::back)
                                }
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
        panel: ServerPanel,
        view: ServerView,
        running: Boolean,
        back: () -> Unit,
    ) {
        val step = view.progress.step
        if (running) {
            if (step != null) KeepAwake()
            Steps(step, view.progress.action)
            Text("Keep Whaleshark open until this finishes.")
        }
        ServerReport(machine.name, view, showingStep = step != null)
        if (view.progress.canCancel || view.signIn) WaitingActions(machine, panel, view, this)
        if (view.progress.result is Outcome.Installed) ConnectionStatus(machine.state())
        if (
            view.failure != null &&
                !view.signIn &&
                view.progress.action in listOf(Operation.INSTALL, Operation.UPDATE)
        ) {
            Action("Try again", "server-retry", enabled = !view.busy) {
                if (view.offer?.install == true || view.offer?.update == true) confirm(panel, view)
                else back()
            }
        }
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
private fun InstallConfirmation(
    machine: Machine,
    view: ServerView,
    back: () -> Unit,
    start: (ServerCommand) -> Unit,
    anyway: () -> Unit,
) {
    val offer = checkNotNull(view.offer)
    val name = machine.name
    val install = offer.install
    val verb = if (install) "Install" else "Update"
    val download =
        offer.facts.size
            ?.let {
                " Download ${fileSize(it.toLong())} for ${offer.facts.cpu?.name?.lowercase()}."
            }
            .orEmpty()
    Text("$verb server ${view.release} on $name?$download")
    Text(
        "The program goes in ~/.local/share/whaleshark/server or \$XDG_DATA_HOME/whaleshark/server if XDG_DATA_HOME is absolute. Data stays in ~/.whaleshark."
    )
    Text(
        "This installs a user service that starts with the computer and can replace an existing service, including one running from a checkout."
    )
    if (!install) Text("Updating restarts the server.")
    if (offer.canWait)
        Text(
            "Update when idle stages the download immediately and waits for 60 consecutive idle seconds to cover gaps between turns."
        )
    val needsIdle =
        if (install) machine.state() is MachineState.Connected else offer.confirmation == null
    if (needsIdle) IdleHold(name, offer.idle)
    CancelFirst(back)
    val enabled = !needsIdle || offer.idle == Idle.IDLE
    if (install)
        Action("Install", "server-install", enabled = enabled, look = Look.FILLED) {
            start(ServerCommand.INSTALL)
        }
    else {
        Action("Update now", "server-update", enabled = enabled, look = Look.FILLED) {
            if (offer.confirmation != null) anyway() else start(ServerCommand.NOW)
        }
        if (offer.canWait) Action("Update when idle", "server-wait") { start(ServerCommand.WAIT) }
    }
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
        val time = LocalDateTime.parse(it, DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss'Z'"))
        val utc = time.format(DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss"))
        Text(
            "Restoring the backup from $utc UTC loses later changes from the restored database. The newer database is kept beside it."
        )
    }
    IdleHold(name, offer.idle)
    CancelFirst(back)
    Action(
        "Roll back",
        "server-rollback",
        enabled = offer.canRollback && offer.idle == Idle.IDLE,
        onClick = rollback,
    )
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
        }

@Composable
private fun Steps(current: Step?, action: Operation?) {
    val steps =
        listOf(Step.SPACE, Step.DOWNLOAD, Step.VERIFY, Step.UNPACK, Step.INSTALL, Step.CLEANUP)
    if (current != null)
        Text(
            "${current.title}, running",
            Modifier.testTag("server-step").semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.titleMedium,
        )
    if (action == Operation.INSTALL || action == Operation.UPDATE) {
        for (step in steps) Text(if (step == current) "› ${step.title}" else step.title)
    }
}
