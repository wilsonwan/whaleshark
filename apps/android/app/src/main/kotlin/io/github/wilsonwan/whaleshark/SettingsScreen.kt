package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun SettingsScreen(
    machines: List<Machine>,
    page: String?,
    subject: String?,
    dialogs: ServerDialogs,
    connect: (MachineEntry) -> Unit,
    open: (page: String, connection: String?) -> Unit,
) {
    Column(Modifier.fillMaxSize().testTag("settings")) {
        Header("Settings")
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            SectionHeading("Connections")
            for (machine in machines) ConnectionRow(
                machine,
                page in connectionPages && subject == machine.entry.id,
                dialogs,
                { connect(machine.entry) },
            ) {
                open("connection", machine.entry.id)
            }
            NavRow("Add a connection", "add", LineIcons.plus, selected = page == "add") {
                open("add", null)
            }
            SectionHeading("General")
            if (machines.isNotEmpty()) {
                NavRow(
                    "Projects",
                    "settings-projects",
                    LineIcons.folder,
                    selected = page == "projects",
                ) {
                    open("projects", null)
                }
                NavRow("Agents", "settings-agents", LineIcons.bot, selected = page == "agents") {
                    open("agents", null)
                }
            }
            NavRow(
                "Notifications",
                "settings-notifications",
                LineIcons.bell,
                selected = page == "notifications",
            ) {
                open("notifications", null)
            }
            NavRow("Phone key", "settings-key", LineIcons.keyRound, selected = page == "key") {
                open("key", null)
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

private val connectionPages = setOf("connection", "server", "edit")

@Composable
private fun ConnectionRow(
    machine: Machine,
    selected: Boolean,
    dialogs: ServerDialogs,
    connect: () -> Unit,
    open: () -> Unit,
) {
    val state = machine.state()
    val colors = MaterialTheme.colorScheme
    Surface(color = if (selected) colors.secondaryContainer else Color.Transparent) {
        Row(
            Modifier.fillMaxWidth()
                .testTag("open-${machine.entry.id}")
                .clickable(onClick = open)
                .semantics { this.selected = selected }
                .heightIn(min = 60.dp)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            Box(Modifier.widthIn(min = 24.dp)) {
                ProvideTextStyle(MaterialTheme.typography.titleMedium) {
                    ConnectionIcon(machine.icon)
                }
            }
            Column(Modifier.weight(1f)) {
                Text(
                    machine.name,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyLarge,
                )
                ConnectionStatus(state)
                if (machine.server != null) ServerRow(machine, state, machine.server, dialogs)
                if (state == null || state is MachineState.NeedsPerson)
                    Action("Connect", "connect-${machine.entry.id}", onClick = connect)
            }
            Icon(
                LineIcons.chevronRight,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
internal fun ConnectionPage(
    machine: Machine,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    connect: () -> Unit,
    identify: () -> Unit,
    open: (page: String) -> Unit,
) {
    val state = machine.state()
    val directory = machine.directory()
    val panel = machine.server
    val connected = state is MachineState.Connected
    val offersServer = panel != null && state.needsServerCard()
    Column(Modifier.fillMaxSize().testTag("connection")) {
        Header(machine.name, back, icon = machine.icon)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                Arrangement.spacedBy(6.dp),
            ) {
                ConnectionStatus(state, !connected && directory.cursor != null)
                for (address in machine.entry.addresses) Text(
                    "${machine.entry.user}@$address",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (state is MachineState.Incompatible) {
                    Text(
                        "The server on ${machine.name} speaks protocol ${state.protocol}, and this app speaks protocol 1."
                    )
                    Text("Server version ${state.server.version.oneLine()}")
                }
                if (!connected && state !is MachineState.Connecting)
                    Action("Connect", "connect", look = Look.FILLED, onClick = connect)
                if (offersServer) ServerCard(machine, panel, dialogs)
            }
            NavRow("Name and icon", "identify", LineIcons.pencil, onClick = identify)
            NavRow("Connection settings", "configure", LineIcons.settings) { open("edit") }
            if (panel != null && !offersServer)
                NavRow("Server", "server", LineIcons.terminal) { open("server") }
        }
    }
}
