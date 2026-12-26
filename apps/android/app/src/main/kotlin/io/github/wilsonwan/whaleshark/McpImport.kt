package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.McpFound
import io.github.wilsonwan.whaleshark.protocol.McpRepositoryFile
import io.github.wilsonwan.whaleshark.sessions.mcp.draft
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val side = Modifier.fillMaxWidth().padding(horizontal = 20.dp)

private val refusals =
    mapOf(
        "not_shared" to "Imported, but only on the hub. Open it there to share it.",
        "conflict" to "Name already in use. The existing server was left unchanged.",
        "limit_reached" to "The list is full.",
        "not_found" to "No longer there, or the ten minutes are over. Look again.",
        "invalid_params" to "It changed or is not valid. Look again.",
    )

/** What was found on one computer, while the page is open. */
internal class McpSearch {
    var project by mutableStateOf(false)
    var agents by mutableStateOf<List<McpFound>?>(null)
    var files by mutableStateOf<Pair<String, List<McpRepositoryFile>>?>(null)
    var chosen by mutableStateOf(emptySet<String>())
    var refused by mutableStateOf(emptyMap<String, String>())
    var copied by mutableStateOf(emptySet<String>())
}

@Composable
internal fun McpImportPage(
    machine: Machine,
    machines: List<Machine>,
    back: (() -> Unit)?,
    leave: () -> Unit,
    open: (String) -> Unit,
) {
    val sessions = machine.sessions ?: return
    val book = sessions.mcp
    val search = retain { McpSearch() }
    val state = machine.state()
    val owner = LocalHub.current
    val used = owner?.choice?.state?.collectAsState()?.value?.used
    val place = machine.mcpHub(machines)?.takeIf { it.isHub && it.shared != null }
    val connected = state is MachineState.Connected && (used == null || place != null)
    val busy = book.busy(McpBook.IMPORT)
    DisposableEffect(book) { onDispose { book.forget(McpBook.IMPORT) } }
    LaunchedEffect(connected) {
        if (connected && search.agents == null && !search.project) book.scan(search)
    }
    Page(
        "Import servers",
        back,
        Modifier.testTag("mcp-import-page"),
        actions =
            listOfNotNull(
                HeaderAction(
                        LineIcons.refreshCw,
                        "Look again",
                        "mcp-scan",
                        enabled = connected && !busy,
                    ) {
                        search.chosen = emptySet()
                        search.refused = emptyMap()
                        book.scan(search)
                    }
                    .takeIf { !search.project }
            ),
        detail = ofComputer(machine, machines),
        bottom =
            if (search.project || search.agents.isNullOrEmpty()) null
            else
                ({
                    Column(side.padding(vertical = 8.dp)) {
                        Action(
                            when {
                                busy -> "Importing…"
                                search.chosen.isEmpty() -> "Import"
                                else -> "Import ${search.chosen.size}"
                            },
                            "mcp-import-chosen",
                            Modifier.fillMaxWidth(),
                            enabled = connected && !busy && search.chosen.isNotEmpty(),
                            look = Look.FILLED,
                        ) {
                            book.import(
                                search,
                                { server ->
                                    place == null || owner?.mcp?.shareImport(place, server) == true
                                },
                                leave,
                            )
                        }
                    }
                }),
    ) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 16.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            Segments(
                listOf(
                    Segment("From agents", "mcp-from-agents"),
                    Segment("From a folder", "mcp-from-project"),
                ),
                if (search.project) 1 else 0,
                side,
            ) {
                search.project = it == 1
            }
            offline(sessions.name, state)?.let { Box(side) { OfflineLine(it) } }
            book.problem(McpBook.IMPORT)?.let {
                Column(side) { McpProblem(it, book.machine) }
            }
            if (place != null) Caption("Imported servers are for all your computers.", side)
            if (search.project)
                FromProject(sessions, search, connected && !busy) {
                    book.copied = it
                    open(MCP_ADD)
                }
            else FromAgents(sessions, search, !busy)
        }
    }
}

@Composable
private fun FromAgents(sessions: MachineSessions, search: McpSearch, free: Boolean) {
    val found = search.agents
    Caption(
        "The agents keep their own servers, and nothing of them is changed. Values found there are saved as keys on ${sessions.name}. Each server is off until you turn it on.",
        side,
    )
    if (found == null) {
        if (!free) Text("Looking…", side)
        return
    }
    if (found.isEmpty())
        Quiet(LineIcons.plug, "The agents on ${sessions.name} have no servers of their own.")
    val taken = sessions.mcpList()?.servers.orEmpty().map { it.name }.toSet()
    for ((source, entries) in found.groupBy { it.agent to it.file }) {
        Group(sessions.agents.name(source.first).marked(), source.second.oneLine().marked())
        for (entry in entries) when (entry) {
            is McpFound.Unreadable -> Box(side) { MessageLine(entry.reason.oneLine().marked()) }
            is McpFound.Server -> {
                val used = entry.offer.name in taken
                val why =
                    search.refused[entry.id]?.let { refusals[it] ?: "It could not be imported." }
                        ?: if (used && entry.id !in search.copied) "Name already in use" else null
                Found(entry, why, entry.id in search.copied, free && !used, search)
            }
        }
    }
    if (found.any { it is McpFound.Server })
        Caption("This list is good for ten minutes.", side.padding(top = 8.dp))
}

@Composable
private fun Found(
    entry: McpFound.Server,
    why: String?,
    copied: Boolean,
    free: Boolean,
    search: McpSearch,
) {
    val chosen = entry.id in search.chosen
    Row(
        Modifier.fillMaxWidth()
            .toggleable(chosen, enabled = free, role = Role.Checkbox) {
                search.chosen = if (it) search.chosen + entry.id else search.chosen - entry.id
            }
            .testTag("mcp-found-${entry.id}")
            .heightIn(min = 56.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Checkbox(chosen || copied, null, enabled = free)
        Column(Modifier.weight(1f)) {
            Text(entry.offer.name, style = MaterialTheme.typography.bodyLarge)
            Text(
                entry.offer.transport.line(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = rowLines(),
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
            )
            if (why != null) Caption(why) else if (copied) Caption("Imported")
        }
    }
}

@Composable
private fun FromProject(
    sessions: MachineSessions,
    search: McpSearch,
    free: Boolean,
    copy: (io.github.wilsonwan.whaleshark.sessions.mcp.McpDraft) -> Unit,
) {
    val directory by sessions.link.directory.snapshot.collectAsState()
    val state by sessions.link.state.collectAsState()
    val projects = directory.orderedFolders(state as? MachineState.Connected)
    val files = search.files
    Caption(
        "Whaleshark never starts servers from the files in a folder. Adding one makes a copy of your own.",
        side,
    )
    if (projects.isEmpty()) {
        Quiet(LineIcons.folder, "There are no folders on ${sessions.name}.")
        return
    }
    if (files == null) {
        Group("Choose a folder")
        for (project in projects) NavRow(
            project.data.name.marked(),
            "mcp-project-${project.id}",
            enabled = free,
            trailing = { RowEnd() },
        ) {
            sessions.mcp.files(search, project.id)
        }
        return
    }
    val name = projects.find { it.id == files.first }?.data?.name?.marked().orEmpty()
    Box(side) { Action("Choose another folder", "mcp-other-project") { search.files = null } }
    if (files.second.none { it.reason != null || !it.servers.isNullOrEmpty() })
        Quiet(LineIcons.plug, "No servers are in the files of $name.")
    for (file in files.second) {
        val servers = file.servers.orEmpty()
        val reason = file.reason
        if (servers.isEmpty() && reason == null) continue
        Group(name, file.file.oneLine().marked())
        if (reason != null) Box(side) { MessageLine(reason.oneLine().marked()) }
        for (offer in servers) NavRow(
            offer.name,
            "mcp-copy-${offer.name}",
            offer.transport.line(),
            enabled = free,
            trailing = { RowEnd(LineIcons.plus, "Add") },
        ) {
            copy(offer.draft())
        }
    }
}
