package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.Status as ServerStatus

internal fun MachineState?.needsServerCard() =
    this is MachineState.NotInstalled ||
        this is MachineState.Incompatible ||
        this is MachineState.NotRunning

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
    val show = state.needsServerCard() || view.repair
    if (show && !view.installing && machine.updateStage() == UpdateStage.None)
        ServerFacts(name, view, compact = true)
    ServerReport(name, view, compact = true)
    if (view.installing)
        CancelInstall(panel, view, "Cancel the install on $name", "-${machine.entry.id}")
    else if (show) OfferButton(machine, panel, view, dialogs, row = true)
}

@Composable
internal fun ServerCard(machine: Machine, panel: ServerPanel, dialogs: ServerDialogs) {
    val view = panel.view()
    val name = machine.name
    val offer = view.offer
    Column(Modifier.fillMaxWidth().testTag("server-card").padding(vertical = 8.dp)) {
        Text(
            if (view.repair) "Server repair" else "Server",
            style = MaterialTheme.typography.titleMedium,
        )
        if (view.installing) {
            KeepAwake()
            InstallSteps(view.progress.step)
            Text("You can look around meanwhile. Keep the app open until it is done.")
            CancelInstall(panel, view)
            return@Column
        }
        ServerFacts(name, view, compact = false)
        ServerReport(name, view)
        UpdateSection(machine, look = Look.FILLED)
        OfferButton(machine, panel, view, dialogs)
        if (offer?.install == true && !view.busy) InstallDetails(view)
        if (view.repair && !view.asksSignIn && !view.installFailed) return@Column
        Action(
            if (view.asksSignIn) "Sign in" else "Check again",
            "server-check",
            enabled = !view.busy,
        ) {
            panel.sendIfCurrent(ServerCommand.CHECK, view)
        }
        val facts = offer?.facts ?: return@Column
        if (view.repair || facts.incomplete) return@Column
        facts.previous?.let { previous ->
            val stage = machine.updateStage()
            val waiting = stage is UpdateStage.Waiting
            if (waiting) Text("Cancel the update before rolling back.")
            Action(
                "Roll back to ${previous.text}…",
                "server-preview",
                enabled =
                    !view.busy &&
                        offer.canRollback &&
                        offer.confirmation == null &&
                        !waiting &&
                        stage !is UpdateStage.Updating,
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
private fun ServerFacts(name: String, view: ServerView, compact: Boolean) {
    if (view.checking) Text("Checking $name…")
    if (view.release == null) view.whyNotInstalled(name)?.let { Text(it) }
    val offer = view.offer ?: return
    val facts = offer.facts
    when (offer.status) {
        ServerStatus.OLDER ->
            view.release?.let { Text("This app carries server $it.") } ?: Text("Older")
        ServerStatus.NOT_INSTALLED ->
            if (compact && !view.installFailed) Text("Whaleshark is not installed on $name.")
        ServerStatus.CURRENT,
        null -> Unit
        else -> offer.message?.let { Text(it) }
    }
    if (view.repair || facts.incomplete) return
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
    if (view.release == null) return
    val offer = view.offer ?: return
    if (machine.updateStage() != UpdateStage.None) return
    val missing = !row && offer.status == ServerStatus.MISSING_TOOLS
    val state = machine.state()
    val text =
        when {
            offer.install && view.installFailed -> "Try again"
            view.repair -> "Repair server"
            offer.install -> "Install the server"
            missing && offer.facts.current == null -> "Install the server"
            else -> return
        }
    val label = if (row) "$text on ${machine.name}" else text
    Action(
        label,
        if (row) "server-offer-${machine.entry.id}" else "server-offer",
        enabled = !missing,
        look = if (!row && (state.needsServerCard() || view.repair)) Look.FILLED else Look.OUTLINED,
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

@Composable
internal fun Machine.installFailed() = server?.let { key(it) { it.view() } }?.installFailed == true

/**
 * What the page a person is on tells about a computer that is to get a server: the install, or why
 * there is none. [connect] signs in to the computer and [open] shows its connection.
 */
@Composable
internal fun InstallNotice(
    machine: Machine,
    dialogs: ServerDialogs,
    connect: () -> Unit,
    open: () -> Unit,
) {
    val panel = machine.server ?: return
    val view = panel.view()
    val state = machine.state()
    val name = machine.name
    val stopped = trouble(name, state).takeIf { state is MachineState.NeedsPerson }
    val waits = view.adding && (state is MachineState.NotInstalled || stopped != null)
    if (!waits && view.progress.action != Operation.INSTALL) return
    val suffix = "-${machine.entry.id}"
    Column(
        Modifier.fillMaxWidth()
            .testTag("install$suffix")
            .padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(4.dp),
    ) {
        if (!view.installing)
            Text(
                if (view.repair) "Repair the server on $name" else "Whaleshark is not on $name yet",
                style = MaterialTheme.typography.titleSmall,
            )
        if (view.installing || stopped == null)
            return@Column InstallHere(name, panel, view, dialogs, suffix = suffix)
        Text(
            "${stopped.text}.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        Action(stopped.action, "install-fix$suffix", look = Look.FILLED) {
            if (stopped.connects) connect() else open()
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
        Idle.BUSY -> Text("An agent is working on $name. Update when it finishes.")
        else -> Text("The app cannot tell whether $name is idle.")
    }
}

private val updateOperations =
    setOf(
        Operation.UPDATE,
        Operation.HAND_OVER,
        Operation.CANCEL_HANDED,
        Operation.HURRY_HANDED,
    )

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
    if (progress.action in updateOperations) return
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
        is Outcome.Installed -> if (!view.repair) Text("Whaleshark is on $name. Connecting…")
        is Outcome.UnexpectedRollback ->
            Text(result.message, color = MaterialTheme.colorScheme.error)
        else -> Unit
    }
    for (change in progress.changedHostKeys) ConnectionStatus(MachineState.NeedsPerson(change))
    view.failure?.let { failure ->
        val why = view.whyNotInstalled(name)
        if (
            progress.action == Operation.INSTALL &&
                (failure.isLog || view.repair && failure.reason == null) &&
                why != null
        ) {
            Text(
                why,
                Modifier.testTag("server-why"),
                color = MaterialTheme.colorScheme.error,
            )
            failure.change?.let { Text(it.message) }
            if (!compact) InstallLog(failure)
            return@let
        }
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
