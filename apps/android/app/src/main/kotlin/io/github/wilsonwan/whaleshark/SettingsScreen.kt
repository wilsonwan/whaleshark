package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun SettingsScreen(page: String?, back: () -> Unit, open: (page: String) -> Unit) {
    var choosing by rememberSaveable { mutableStateOf(false) }
    val setting = LocalSessionIcon.current
    Page("Settings", back, Modifier.testTag("settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            NavRow(
                "Icon in session lists",
                "settings-icon",
                LineIcons.image,
                setting.value.label,
            ) {
                choosing = true
            }
            NavRow(
                "Notifications",
                "settings-notifications",
                LineIcons.bell,
                selected = page == "notifications",
            ) {
                open("notifications")
            }
            NavRow("Phone key", "settings-key", LineIcons.keyRound, selected = page == "key") {
                open("key")
            }
            NavRow("App lock", "settings-lock", LineIcons.lockKeyhole, selected = page == "lock") {
                open("lock")
            }
            NavRow("About", "settings-about", LineIcons.info, selected = page == "about") {
                open("about")
            }
        }
    }
    if (choosing)
        Sheet("Icon in session lists", { choosing = false }) {
            Column(Modifier.padding(vertical = 8.dp)) {
                for (choice in SessionIcon.entries) Option(
                    choice.label,
                    "session-icon-$choice",
                    setting.value == choice,
                ) {
                    setting.choose(choice)
                    choosing = false
                }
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
    Page(machine.name, back, Modifier.testTag("connection"), icon = machine.icon) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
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
