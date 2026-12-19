package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** The state in the few words that fit under the name of a connection. */
internal fun MachineState?.brief(): String =
    when (this) {
        null -> "Needs access to your local network"
        MachineState.Idle -> "Not connected"
        is MachineState.Connecting -> "Connecting…"
        is MachineState.Connected ->
            if (warnings().isEmpty()) "Connected" else "Connected, but a host key changed"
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
        Modifier.padding(start = 20.dp, top = 14.dp, end = 20.dp, bottom = 4.dp).semantics {
            heading()
        },
        fontWeight = FontWeight.SemiBold,
        style = MaterialTheme.typography.headlineSmall,
    )
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).testTag("side-menu")) {
        SectionHeading("Connections")
        ConnectionRows(sources, machines, dialogs, actions.connections)
        if (sources.isNotEmpty()) {
            SectionHeading("Manage")
            val projects = sources.sumOf { it.directory.projects().size }
            val agents =
                sources.flatMap { it.sessions?.agents?.cached.orEmpty() }.distinctBy { it.id }.size
            val archived = sources.sumOf { it.directory.archivedCount() ?: 0 }
            NavRow(
                "Projects",
                "manage-projects",
                LineIcons.folder,
                trailing = { Count(projects) },
            ) {
                actions.open("projects")
            }
            NavRow(
                "Agents",
                "manage-agents",
                LineIcons.squareTerminal,
                trailing = { Count(agents) },
            ) {
                actions.open("agents")
            }
            NavRow(
                "Archived sessions",
                "manage-archives",
                LineIcons.archive,
                enabled = sources.any { it.sessions != null },
                trailing = { Count(archived.toInt()) },
                onClick = actions.archives,
            )
        }
    }
    Surface(
        { actions.open("settings") },
        Modifier.fillMaxWidth().padding(14.dp).testTag("settings-open"),
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
    ) {
        Row(
            Modifier.heightIn(min = touchTarget).padding(horizontal = 18.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.settings, contentDescription = null, Modifier.size(iconSize))
            Text("Settings", style = MaterialTheme.typography.titleMedium)
        }
    }
}

@Composable
private fun Count(count: Int) {
    if (count > 0)
        Text(
            "$count",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
}

/** Every connection, and the way to add one. */
@Composable
internal fun ConnectionRows(
    sources: List<HomeSource>,
    machines: List<Machine>,
    dialogs: ServerDialogs,
    actions: ConnectionActions,
) {
    for (source in sources) ConnectionRow(
        source,
        machines.find { it.entry.id == source.id },
        dialogs,
        actions,
    )
    NavRow("Add a connection", "add", LineIcons.plus, trailing = {}, onClick = actions.add)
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
    Row(
        Modifier.fillMaxWidth()
            .clickable(role = Role.Button) { actions.open(source.id) }
            .testTag("open-${source.id}")
            .heightIn(min = 60.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
            Box(Modifier.widthIn(min = 24.dp)) {
                ProvideTextStyle(MaterialTheme.typography.titleMedium) {
                    ConnectionIcon(source.icon)
                }
            }
        }
        Column(Modifier.weight(1f)) {
            Text(
                source.name,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            Text(
                source.state.brief(),
                color =
                    when {
                        trouble != null -> tokens[ColorTokens.statusApprBadgeFg]
                        source.connected != null -> tokens[ColorTokens.statusDone]
                        else -> colors.onSurfaceVariant
                    },
                style = MaterialTheme.typography.bodyMedium,
            )
            if (machine?.server != null) ServerRow(machine, source.state, machine.server, dialogs)
        }
        if (trouble != null && !source.state.needsServerCard())
            Action(
                trouble.action,
                "fix-${source.id}",
                enabled = source.state !is MachineState.Connecting,
            ) {
                actions.fix(source.id, trouble)
            }
    }
}
