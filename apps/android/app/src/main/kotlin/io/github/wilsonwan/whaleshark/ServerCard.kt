package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.Status as ServerStatus

internal fun MachineState?.needsServerCard() =
    this is MachineState.NotInstalled || this is MachineState.Incompatible

@Composable
internal fun ServerScreen(machine: Machine, dialogs: ServerDialogs, back: (() -> Unit)?) {
    val panel = machine.server ?: return
    Page("Server · ${machine.name}", back, icon = machine.icon) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
            ConnectionStatus(machine.state())
            ServerCard(machine, panel, dialogs)
        }
    }
}

@Composable
internal fun ServerRow(
    machine: Machine,
    state: MachineState?,
    panel: ServerPanel,
    dialogs: ServerDialogs,
) {
    val view = panel.view()
    val name = machine.name
    if (!view.installing && (view.offer != null || view.checking))
        ServerFacts(name, state, view, compact = true)
    ServerReport(name, view, compact = true)
    if (view.installing)
        CancelInstall(panel, view, "Cancel the install on $name", "-${machine.entry.id}")
    else if (view.updateWaits || view.signIn)
        WaitingActions(machine, panel, view, dialogs, row = true)
    else if (state.needsServerCard()) OfferButton(machine, panel, view, dialogs, row = true)
}

@Composable
internal fun ServerCard(machine: Machine, panel: ServerPanel, dialogs: ServerDialogs) {
    val view = panel.view()
    val name = machine.name
    val offer = view.offer
    Column(Modifier.fillMaxWidth().testTag("server-card").padding(vertical = 8.dp)) {
        Text("Server", style = MaterialTheme.typography.titleMedium)
        if (view.installing) {
            KeepAwake()
            InstallSteps(view.progress.step)
            Text("You can look around meanwhile. Keep the app open until it is done.")
            CancelInstall(panel, view)
            return@Column
        }
        ServerFacts(name, machine.state(), view, compact = false)
        ServerReport(name, view)
        if (view.updateWaits || view.signIn) WaitingActions(machine, panel, view, dialogs)
        else {
            OfferButton(machine, panel, view, dialogs)
            if (offer?.install == true && !view.busy) InstallDetails(view)
        }
        if (view.progress.action == Operation.UPDATE && !view.progress.waiting)
            Action(if (view.running) "Show progress" else "Show result", "server-progress") {
                dialogs.progress(panel)
            }
        Action(
            if (view.asksSignIn) "Sign in" else "Check again",
            "server-check",
            enabled = !view.busy,
        ) {
            panel.sendIfCurrent(ServerCommand.CHECK, view)
        }
        val facts = offer?.facts ?: return@Column
        facts.previous?.let { previous ->
            Action(
                "Roll back to ${previous.text}…",
                "server-preview",
                enabled = !view.busy && offer.canRollback && offer.confirmation == null,
            ) {
                dialogs.preview(panel, view)
            }
        }
        if (facts.current != null)
            when (facts.linger) {
                "no" -> {
                    Text("The server stops when you log out of $name.")
                    var sent by remember(panel, view) { mutableStateOf(false) }
                    Action("Keep it running", "server-linger", enabled = !view.busy && !sent) {
                        if (!sent) sent = panel.sendIfCurrent(ServerCommand.LINGER, view)
                    }
                }
                "unknown" -> Text("The server may stop when you log out of $name.")
            }
    }
}

@Composable
private fun ServerFacts(name: String, state: MachineState?, view: ServerView, compact: Boolean) {
    if (view.checking) Text("Checking $name…")
    if (view.release == null) Text("This build of the app carries no server release.")
    val offer = view.offer ?: return
    val facts = offer.facts
    when (offer.status) {
        ServerStatus.NOT_INSTALLED ->
            if (state !is MachineState.Connected) Text("Whaleshark is not installed on $name.")
        ServerStatus.OLDER ->
            Text(view.release?.let { "Older · This app carries server $it." } ?: "Older")
        ServerStatus.CURRENT,
        null -> Unit
        else -> offer.message?.let { Text(it) }
    }
    facts.current?.let { Text("Installed server ${it.text}") }
    if (!compact && facts.versions.isNotEmpty())
        Text("Kept versions: " + facts.versions.joinToString { it.text })
}

@Composable
private fun OfferButton(
    machine: Machine,
    panel: ServerPanel,
    view: ServerView,
    dialogs: ServerDialogs,
    row: Boolean = false,
) {
    if (view.busy) return
    val version = view.release ?: return
    val offer = view.offer ?: return
    val missing = !row && offer.status == ServerStatus.MISSING_TOOLS
    val state = machine.state()
    val text =
        when {
            offer.update -> "Update the server to $version"
            offer.install && view.installFailed -> "Try again"
            offer.install -> "Install the server"
            missing ->
                if (
                    offer.facts.current != null ||
                        state is MachineState.Incompatible ||
                        (state is MachineState.NotInstalled &&
                            state.reason == NotInstalledReason.Old)
                )
                    "Update the server to $version"
                else "Install the server"
            else -> return
        }
    val label = if (row) "$text on ${machine.name}" else text
    Action(
        label,
        if (row) "server-offer-${machine.entry.id}" else "server-offer",
        enabled = !missing,
        look = if (!row && state.needsServerCard()) Look.FILLED else Look.OUTLINED,
    ) {
        dialogs.confirm(panel, view)
    }
}

@Composable
internal fun CancelInstall(
    panel: ServerPanel,
    view: ServerView,
    text: String = "Cancel",
    suffix: String = "",
) {
    if (view.progress.canCancel)
        Action(text, "server-cancel$suffix") { panel.sendIfCurrent(ServerCommand.CANCEL, view) }
}

@Composable
internal fun Machine.installs() = server?.let { key(it) { it.view() } }?.installing == true

/** What the page a person is on tells about the install on a computer that was just added. */
@Composable
internal fun InstallNotice(machine: Machine, dialogs: ServerDialogs) {
    val panel = machine.server ?: return
    val view = panel.view()
    val state = machine.state()
    val waits = view.adding && state is MachineState.NotInstalled
    if (!waits && view.progress.action != Operation.INSTALL) return
    Column(
        Modifier.fillMaxWidth()
            .testTag("install-${machine.entry.id}")
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        if (!view.installing) return@Column ServerRow(machine, state, panel, dialogs)
        KeepAwake()
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            Column(Modifier.weight(1f)) {
                Text(
                    "Installing Whaleshark on ${machine.name}",
                    style = MaterialTheme.typography.titleSmall,
                )
                ServerReport(machine.name, view, compact = true)
            }
            CancelInstall(panel, view, suffix = "-${machine.entry.id}")
        }
    }
}

internal fun ServerPanel.sendIfCurrent(command: ServerCommand, shown: ServerView): Boolean {
    if (command == ServerCommand.CANCEL) {
        val now = current().progress
        if (!shown.progress.canCancel || !now.canCancel) return false
        if (shown.progress.action != now.action) return false
    } else if (current() != shown) return false
    send(command, shown)
    return true
}

@Composable
internal fun IdleHold(name: String, idle: Idle?) {
    when (idle) {
        Idle.IDLE -> Unit
        Idle.BUSY -> Text("A session is working on $name. Update when it finishes.")
        else -> Text("The app cannot tell whether $name is idle.")
    }
}

@Composable
internal fun WaitingActions(
    machine: Machine,
    panel: ServerPanel,
    view: ServerView,
    dialogs: ServerDialogs,
    row: Boolean = false,
) {
    val name = machine.name
    val suffix = if (row) "-${machine.entry.id}" else ""
    val offer = view.offer
    if (view.updateWaits) {
        Action(if (row) "Cancel update on $name" else "Cancel", "server-cancel$suffix") {
            panel.sendIfCurrent(ServerCommand.CANCEL, view)
        }
    }
    if ((view.progress.waiting || view.signIn) && view.release != null) {
        var sent by remember(panel, view) { mutableStateOf(false) }
        IdleHold(name, offer?.idle)
        Action(
            if (row) "Update now on $name" else "Update now",
            "server-now$suffix",
            enabled = offer?.idle == Idle.IDLE && offer.canWait && !view.checking && !sent,
        ) {
            if (!sent && panel.sendIfCurrent(ServerCommand.NOW, view)) {
                sent = true
                if (view.signIn) dialogs.progress(panel)
            }
        }
    }
    if (view.updateWaits) {
        Text("The update waits while Whaleshark is open and connected to $name.")
        if (!row)
            Text(
                "Hiding the app or losing the connection resets the full minute. The wait is lost if the app process ends."
            )
    }
}

private const val LINGER_COMMAND = "sudo loginctl enable-linger <user>"

private fun markedName(name: String) = buildString {
    for (c in name) {
        if (c in hiddenCharacters)
            append("[U+" + c.code.toString(16).uppercase().padStart(4, '0') + "]")
        else append(c)
    }
}

@Composable
internal fun ServerReport(
    name: String,
    view: ServerView,
    compact: Boolean = false,
    showingStep: Boolean = false,
) {
    val progress = view.progress
    if (view.updateWaits) Text("Update waiting for idle")
    if (!showingStep && view.running && !progress.waiting && progress.action != Operation.PROBE)
        Text(
            progress.step?.title
                ?: when (progress.action) {
                    Operation.PREVIEW -> "Checking the previous version"
                    Operation.ROLLBACK -> "Rolling back"
                    Operation.LINGER -> "Setting the server to keep running"
                    else -> "Preparing setup…"
                }
        )
    when (val result = progress.result) {
        is Outcome.Installed -> Text("Whaleshark is on $name. Connecting…")
        is Outcome.UnexpectedRollback ->
            Text(result.message, color = MaterialTheme.colorScheme.error)
        else -> Unit
    }
    for (change in progress.changedHostKeys) ConnectionStatus(MachineState.NeedsPerson(change))
    view.failure?.let { failure ->
        FailureBlock(failure, compact, "server-error")
        val marked = markedName(name)
        if (
            !compact &&
                progress.action == Operation.LINGER &&
                failure.step == Step.LINGER &&
                failure.message ==
                    "$marked needs an administrator for this. Run $LINGER_COMMAND on $marked, then press Check again."
        ) {
            Text("In your own terminal on $marked, replace <user> with your username.")
            CopyButton("Copy command", "server-command", LINGER_COMMAND)
        }
    }
    view.refreshFailure?.let { FailureBlock(it, compact, "server-refresh-error") }
}

@Composable
private fun FailureBlock(failure: ServerFailure, compact: Boolean, tag: String) {
    failure.reason?.let { ConnectionStatus(MachineState.NeedsPerson(it)) }
    failure.step
        ?.takeUnless { failure.unknown }
        ?.let {
            val status =
                when {
                    !failure.launched -> "did not start"
                    else -> "failed"
                }
            Text("${it.title}, $status" + (failure.exit?.let { code -> " (exit $code)" } ?: ""))
        }
    Text(
        failure.message,
        if (compact) Modifier
        else Modifier.testTag(tag).heightIn(max = 192.dp).verticalScroll(rememberScrollState()),
        maxLines = if (compact) 3 else Int.MAX_VALUE,
        fontFamily = FontFamily.Monospace,
        color = MaterialTheme.colorScheme.error,
    )
    failure.change?.let { if (!failure.message.contains(it.message)) Text(it.message) }
    if (!compact) CopyButton("Copy diagnostic", "$tag-copy", failure.message)
}

@Composable
internal fun CopyButton(text: String, tag: String, value: String) {
    val context = LocalContext.current
    Action(text, tag) {
        context
            .getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText(text, value))
    }
}
