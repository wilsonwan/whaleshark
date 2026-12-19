package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** A page of Settings, or a place in the side sheet that only search shows here. */
internal class SettingsEntry(
    val id: String,
    val title: String,
    val group: String,
    val icon: ImageVector,
    val words: String,
    val place: Boolean = false,
)

internal val settingsEntries =
    listOf(
        SettingsEntry(
            "appearance",
            "Appearance",
            "App",
            LineIcons.moon,
            "theme colour color mode light dark system icon session lists project agent",
        ),
        SettingsEntry(
            "dictation",
            "Dictation",
            "App",
            LineIcons.mic,
            "voice speech microphone cloud model key clean up",
        ),
        SettingsEntry(
            "notifications",
            "Notifications",
            "App",
            LineIcons.bell,
            "alerts approval question finished failed sound",
        ),
        SettingsEntry(
            "connections",
            "Connections",
            "Work",
            LineIcons.server,
            "machines servers ssh connect add",
        ),
        SettingsEntry(
            "new-sessions",
            "New sessions",
            "Work",
            LineIcons.squarePen,
            "agent model thinking level title writer model api permission mode trust project limit reset continue snooze composer suggest next prompt prediction",
        ),
        SettingsEntry(
            "worktrees",
            "Worktrees",
            "Work",
            LineIcons.gitBranch,
            "branch names prefix semantic custom instructions fetch cleanup remove merged folder",
        ),
        SettingsEntry("mcp", "MCP servers", "Work", LineIcons.wrench, "tools servers"),
        SettingsEntry("key", "Phone key", "This phone", LineIcons.keyRound, "ssh public key copy"),
        SettingsEntry(
            "lock",
            "App lock",
            "This phone",
            LineIcons.lockKeyhole,
            "lock unlock fingerprint screen lock hide titles privacy",
        ),
        SettingsEntry(
            "about",
            "About",
            "This phone",
            LineIcons.info,
            "version copy check for updates now release notes what's new connections server getting started help report a problem bug issue details source code github project licence license mit open source licences licenses legal notices",
        ),
        SettingsEntry(
            "projects",
            "Projects",
            "Side sheet",
            LineIcons.folder,
            "folders trust add rename",
            place = true,
        ),
        SettingsEntry(
            "agents",
            "Agents",
            "Side sheet",
            LineIcons.bot,
            "setup sign in install",
            place = true,
        ),
        SettingsEntry(
            "archived",
            "Archived sessions",
            "Side sheet",
            LineIcons.archive,
            "archive restore old",
            place = true,
        ),
    )

/** The entries whose words hold every word of [query], or the pages when it is blank. */
internal fun settingsMatches(query: String): List<SettingsEntry> {
    val terms = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (terms.isEmpty()) return settingsEntries.filter { !it.place }
    return settingsEntries.filter { entry ->
        val text = "${entry.group} ${entry.title} ${entry.words}".lowercase()
        terms.all { it in text }
    }
}

@Composable
internal fun SettingsScreen(
    page: String?,
    machine: Machine?,
    connections: Int,
    back: () -> Unit,
    open: (page: String) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    val values = settingsValues(machine, connections)
    Page("Settings", back, Modifier.testTag("settings")) {
        OutlinedTextField(
            query,
            { query = it },
            Modifier.fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp)
                .testTag("settings-search"),
            placeholder = { Text("Search settings") },
            leadingIcon = { Icon(LineIcons.search, contentDescription = null) },
            trailingIcon =
                if (query.isEmpty()) null
                else
                    ({
                        IconAction(LineIcons.x, "Clear search", "settings-search-clear") {
                            query = ""
                        }
                    }),
            singleLine = true,
            shape = MaterialTheme.shapes.extraLarge,
        )
        val shown = settingsMatches(query)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 16.dp)) {
            if (shown.isEmpty())
                item(key = "none", contentType = "none") {
                    Quiet(LineIcons.search, "No settings match.")
                }
            for ((group, entries) in shown.groupBy { it.group }) {
                item(key = "group-$group", contentType = "group") {
                    Text(
                        group,
                        Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp)
                            .semantics { heading() },
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.titleSmall,
                    )
                }
                items(entries, key = { it.id }, contentType = { "row" }) { entry ->
                    NavRow(
                        entry.title,
                        "settings-${entry.id}",
                        entry.icon,
                        values[entry.id],
                        selected = page == entry.id,
                    ) {
                        open(entry.id)
                    }
                }
            }
        }
    }
}

/** The short current value of each page, where there is one. */
@Composable
private fun settingsValues(machine: Machine?, connections: Int): Map<String, String> {
    val phone = LocalPhoneSettings.current
    val directory = machine?.directory()
    val settings =
        directory?.entities?.get(EntityKey("settings", "machine"))?.data as? EntityData.Settings
    val mcp = directory?.entities?.get(EntityKey("mcp", "machine"))?.data as? EntityData.Mcp
    val sessions = machine?.sessions
    return buildMap {
        put("appearance", phone.theme.label)
        put("connections", if (connections == 0) "None" else "$connections")
        if (settings != null && sessions != null && settings.knowsNewSessionAgent)
            put("new-sessions", presetText(sessions, settings.newSessionAgent))
        settings?.branchNaming?.let { put("worktrees", branchNames.getValue(it)) }
        mcp?.let {
            put(
                "mcp",
                if (it.servers.isEmpty()) "None"
                else "${it.servers.count { server -> server.enabled }} of ${it.servers.size} on",
            )
        }
        put("about", BuildConfig.VERSION_NAME)
    }
}

@Composable
internal fun ConnectionsPage(
    sources: List<HomeSource>,
    machines: List<Machine>,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    actions: ConnectionActions,
) {
    Page("Connections", back, Modifier.testTag("connections")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            if (sources.isEmpty()) Quiet(LineIcons.server, "No connections yet.")
            ConnectionRows(sources, machines, dialogs, actions)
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
            NavRow("Connection help", "check-connection", LineIcons.circleHelp) { open("help") }
            if (panel != null && !offersServer)
                NavRow("Server", "server", LineIcons.terminal) { open("server") }
        }
    }
}
