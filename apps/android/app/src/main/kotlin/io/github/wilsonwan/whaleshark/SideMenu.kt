package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.pageTitle
import io.github.wilsonwan.whaleshark.theme.rowCorner

private const val CONNECTED = "Connected"

/** The state in the few words that fit under the name of a connection. */
internal fun MachineState?.brief(): String =
    when (this) {
        null -> "Needs access to your local network"
        MachineState.Idle -> "Not connected"
        is MachineState.Connecting -> if (starting) "The server is starting…" else "Connecting…"
        is MachineState.Connected ->
            if (warnings().isEmpty()) CONNECTED else "Connected, but a host key changed"
        is MachineState.Reconnecting,
        is MachineState.Failed -> "Cannot be reached"
        is MachineState.NeedsPerson ->
            when (reason) {
                is NeedsPersonReason.HostKeyUnknown -> "Has a host key to check"
                is NeedsPersonReason.HostKeyChanged -> "The host key changed"
                NeedsPersonReason.SignInNeeded -> "Asks you to sign in"
                NeedsPersonReason.AuthRejected -> "Did not accept the sign-in"
                NeedsPersonReason.KeyUnreadable -> "This phone's key cannot be read"
            }
        is MachineState.NotInstalled ->
            if (reason == NotInstalledReason.Missing) "Whaleshark is not installed"
            else "The server needs an update"
        is MachineState.NotRunning -> "The server is not running"
        is MachineState.Incompatible -> "Needs the same version as this app"
    }

internal class ConnectionActions(
    val open: (connection: String) -> Unit,
    val add: () -> Unit,
    val fix: (connection: String, Trouble) -> Unit,
)

internal class SideMenuActions(
    val open: (page: String) -> Unit,
    val archives: () -> Unit,
    val connections: ConnectionActions,
)

@Composable
internal fun ColumnScope.SideMenu(
    sources: List<HomeSource>,
    machines: List<Machine>,
    dialogs: ServerDialogs,
    actions: SideMenuActions,
) {
    Text(
        "Whaleshark",
        Modifier.padding(start = 20.dp, top = 24.dp, end = 20.dp, bottom = 8.dp).semantics {
            heading()
        },
        style = pageTitle.copy(fontSize = 26.sp, lineHeight = 32.sp),
    )
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).testTag("side-menu")) {
        SectionHeading("Connections", side = 20.dp)
        ConnectionRows(sources, machines, dialogs, actions.connections)
        if (sources.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            SectionHeading("Manage", side = 20.dp)
            NavRow("Projects", "manage-projects", LineIcons.folder) { actions.open("projects") }
            NavRow("Agents", "manage-agents", LineIcons.squareTerminal) { actions.open("agents") }
            NavRow(
                "Archived sessions",
                "manage-archives",
                LineIcons.archive,
                enabled = sources.any { it.sessions != null },
                onClick = actions.archives,
            )
        }
    }
    Surface(
        { actions.open("settings") },
        Modifier.padding(16.dp).testTag("settings-open"),
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Row(
            Modifier.heightIn(min = touchTarget).padding(start = 18.dp, end = 22.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.settings, contentDescription = null, Modifier.size(iconSize))
            Text("Settings", style = MaterialTheme.typography.titleMedium)
        }
    }
}

/** Every connection, and the way to add one. */
@Composable
internal fun ConnectionRows(
    sources: List<HomeSource>,
    machines: List<Machine>,
    dialogs: ServerDialogs,
    actions: ConnectionActions,
) {
    UpdateAll(machines)
    for (source in sources) ConnectionRow(
        source,
        machines.find { it.entry.id == source.id },
        dialogs,
        actions,
    )
    NavRow("Add a connection", "add", LineIcons.plus, onClick = actions.add)
}

@Composable
private fun ConnectionRow(
    source: HomeSource,
    machine: Machine?,
    dialogs: ServerDialogs,
    actions: ConnectionActions,
) {
    val colors = MaterialTheme.colorScheme
    val tokens = LocalWhalesharkColors.current
    val trouble = source.trouble
    val update = machine?.updateStage() ?: UpdateStage.None
    val words =
        if (machine?.installs() == true) "Installing Whaleshark"
        else machine?.updateWords() ?: source.state.brief()
    val quiet = words == CONNECTED
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .clickable(role = Role.Button) { actions.open(source.id) }
            .testTag("open-${source.id}")
            .then(if (quiet) Modifier.semantics { stateDescription = CONNECTED } else Modifier)
            .heightIn(min = 56.dp)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
            Box(Modifier.widthIn(min = 24.dp)) {
                ProvideTextStyle(MaterialTheme.typography.bodyLarge) {
                    ConnectionIcon(source.icon)
                }
            }
        }
        Column(Modifier.weight(1f)) {
            Text(
                source.name,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            if (!quiet)
                Text(
                    words,
                    color =
                        if (update != UpdateStage.None) colors.onSurfaceVariant
                        else if (trouble != null || source.connected != null)
                            tokens[ColorTokens.statusApprBadgeFg]
                        else colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            InStepProblem(source.id)
            if (machine?.server != null) ServerRow(machine, source.state, machine.server, dialogs)
            if (machine != null) UpdateDetails(machine)
        }
        if (machine != null) UpdateButton(machine)
        if (quiet) Box(Modifier.size(8.dp).background(tokens[ColorTokens.statusDone], CircleShape))
        if (trouble != null && update == UpdateStage.None && !source.state.needsServerCard())
            Action(
                trouble.action,
                "fix-${source.id}",
                enabled = source.state !is MachineState.Connecting,
                look = Look.TONAL,
            ) {
                actions.fix(source.id, trouble)
            }
    }
}
