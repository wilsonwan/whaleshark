package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.mcp.McpNeed
import io.github.wilsonwan.whaleshark.sessions.mcp.TOO_OLD_FOR_MCP
import io.github.wilsonwan.whaleshark.sessions.mcp.choice
import io.github.wilsonwan.whaleshark.sessions.mcp.choices
import io.github.wilsonwan.whaleshark.sessions.mcp.keys
import io.github.wilsonwan.whaleshark.sessions.mcp.mcp
import io.github.wilsonwan.whaleshark.sessions.mcp.mcpHost
import io.github.wilsonwan.whaleshark.sessions.mcp.need
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val MCP_ADD = "mcp-add"
internal const val MCP_IMPORT = "mcp-import"
internal const val MCP_SERVER = "mcp-server"
internal const val MCP_EDIT = "mcp-edit"

private val besideRow = 20.dp

internal fun McpTransport.line() =
    when (this) {
            is McpTransport.Remote -> mcpHost(url)
            is McpTransport.Program ->
                (listOf(command.substringAfterLast("/")) + args).joinToString(" ")
        }
        .oneLine()
        .marked()

internal val McpNeed.words
    get() = if (this is McpNeed.Key) "Needs a key" else "Signed out"

internal val McpNeed.button
    get() = if (this is McpNeed.Key) "Add the key" else "Sign in"

internal fun McpKey.title() =
    if (this == McpKey.ClientSecret) "Client secret" else name.oneLine().marked()

@Composable
internal fun MachineSessions.mcpList() = link.directory.snapshot.collectAsState().value.mcp()

internal fun ofComputer(machine: Machine, machines: List<Machine>): (@Composable () -> Unit)? =
    if (machines.size < 2) null else ({ PlaceLine(machine.name, null) })

@Composable
internal fun McpProblem(message: String, sessions: MachineSessions) {
    MessageLine(message)
    if (message == TOO_OLD_FOR_MCP) UpdateHere(sessions)
}

@Composable
internal fun McpPage(
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
    open: (String) -> Unit,
) {
    val owner = LocalHub.current
    val used = owner?.choice?.state?.collectAsState()?.value?.used
    if (owner != null && used != null) {
        HubList(owner, used, machines, back) { target, page ->
            pick(target.entry.id)
            open(page)
        }
        return
    }
    val known = machine?.sessions?.mcpList()
    val connected = machine?.state() is MachineState.Connected
    val add =
        HeaderAction(LineIcons.plus, "Add a server", "mcp-add", connected) { open(MCP_ADD) }
            .takeIf {
                known != null && known.servers.isNotEmpty() && known.servers.size < MAX_MCP_SERVERS
            }
    ServerPage("MCP servers", "mcp", machine, machines, pick, back, actions = listOfNotNull(add)) {
        targets ->
        val sessions = targets.sessions
        val mcp = sessions.mcpList()
        Caption(
            "A hub can hold MCP servers for all your computers.",
            Modifier.padding(horizontal = besideRow, vertical = 8.dp),
        )
        when {
            mcp == null -> {
                NeedsNewerServer(
                    LineIcons.plug,
                    "The server on ${sessions.name} is too old to give its agents extra tools.",
                ) {
                    it.sessions === sessions
                }
            }
            mcp.servers.isEmpty() -> {
                Quiet(
                    LineIcons.plug,
                    "MCP servers give agents extra tools, such as your issues, notes or a database.",
                )
                Centred {
                    Action("Add", "mcp-first", enabled = connected, look = Look.FILLED) {
                        open(MCP_ADD)
                    }
                    Action("Import", "mcp-import", enabled = connected) { open(MCP_IMPORT) }
                }
            }
            else -> {
                Caption(
                    "Extra tools for agents. Sign in once for all of them.",
                    Modifier.padding(horizontal = besideRow, vertical = 8.dp),
                )
                machine?.let { RanForOthers(it, mcp.servers, false) }
                for (server in mcp.servers) key(server.id) {
                    McpRow(sessions.mcp, server, connected, null) {
                        open("$MCP_SERVER/${server.id}")
                    }
                }
                if (mcp.servers.size >= MAX_MCP_SERVERS)
                    Caption(
                        "The list is full with $MAX_MCP_SERVERS servers. Remove one to add another.",
                        Modifier.padding(horizontal = besideRow, vertical = 8.dp),
                    )
                else
                    NavRow(
                        "Import servers",
                        "mcp-import",
                        "From the settings of your agents, or from a folder",
                        enabled = connected,
                        trailing = { RowEnd() },
                    ) {
                        open(MCP_IMPORT)
                    }
            }
        }
    }
}

@Composable
private fun Centred(content: @Composable () -> Unit) =
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = besideRow),
        Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    ) {
        content()
    }

@Composable
internal fun McpRow(
    book: McpBook,
    server: McpServer,
    connected: Boolean,
    place: McpHub?,
    open: () -> Unit,
) {
    val moved = place?.moved(server.id)
    var removing by rememberSaveable { mutableStateOf(false) }
    val need = server.need
    val free = connected && !book.busy(server.id)
    Column(Modifier.fillMaxWidth().padding(horizontal = besideRow, vertical = 6.dp)) {
        Row(Modifier, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Column(
                Modifier.weight(1f)
                    .heightIn(min = touchTarget)
                    .clickable(onClickLabel = "Open", role = Role.Button, onClick = open)
                    .testTag("mcp-${server.id}")
                    .semantics(mergeDescendants = true) {},
                Arrangement.Center,
            ) {
                Text(server.name, style = MaterialTheme.typography.bodyLarge)
                Text(
                    server.transport.line(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = rowLines(),
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
                val command = server.transport as? McpTransport.Program
                if (command != null) {
                    val directory by book.machine.link.directory.snapshot.collectAsState()
                    val rules = directory.mcp()?.choices(server.id).orEmpty()
                    val only =
                        rules.singleOrNull()?.takeIf {
                            !server.enabled && it.on && it.scope == McpScope.PROJECT
                        }
                    val access =
                        when {
                            only != null ->
                                "Only in " +
                                    (directory.projectChoosers().find { it.id == only.id }?.name
                                        ?: only.id)
                            rules.isNotEmpty() -> "Custom access"
                            server.enabled -> "All folders"
                            else -> "Off"
                        }
                    val keys =
                        command.secretEnv.joinToString("") {
                            " · " + it.name + if (it.set) " set" else " not set"
                        }
                    Text(access + keys, style = MaterialTheme.typography.bodyMedium)
                }
                if (place?.isHub == true && place.shared(server.id) != null)
                    Text(
                        "For other computers too",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                if (need != null) Text(need.words, style = MaterialTheme.typography.bodyMedium)
            }
            Box(
                Modifier.toggleable(server.enabled, enabled = free, role = Role.Switch) {
                        book.enable(server, it)
                    }
                    .testTag("mcp-on-${server.id}")
                    .semantics { contentDescription = "${server.name} on for every session" }
                    .sizeIn(minWidth = touchTarget, minHeight = touchTarget),
                Alignment.Center,
            ) {
                Switch(server.enabled, null, enabled = free)
            }
        }
        if (need != null)
            Action(
                need.button,
                "mcp-solve-${server.id}",
                Modifier.semantics { contentDescription = "${need.button}: ${server.name}" },
                enabled = free,
                look = Look.TONAL,
            ) {
                book.solve(server)
            }
        book.moveNotice(server.id)?.let { Caption(it) }
        if (moved != null) {
            Caption(moved.words())
            if (moved.done)
                Action(
                    "Remove…",
                    "mcp-remove-${server.id}",
                    Modifier.semantics { contentDescription = "Remove ${server.name} here" },
                    enabled = free,
                ) {
                    removing = true
                }
        }
        book.problem(server.id)?.let { McpProblem(it, book.machine) }
    }
    if (removing) RemoveDialog(server, free, { removing = false }) { book.remove(server) }
}

@Composable
private fun RemoveDialog(
    server: McpServer,
    free: Boolean,
    dismiss: () -> Unit,
    remove: () -> Unit,
) =
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Remove ${server.name}?") },
        text = {
            Text(
                "Agents lose access immediately. Any running server processes stop. Its saved keys and your choices by folder and agent will no longer be used."
            )
        },
        confirmButton = {
            Action("Remove", "mcp-confirm-remove", enabled = free, look = Look.DANGER) {
                dismiss()
                remove()
            }
        },
        dismissButton = { Action("Cancel", "mcp-cancel-remove", onClick = dismiss) },
    )

@Composable
internal fun McpServerPage(
    machine: Machine,
    machines: List<Machine>,
    id: String,
    back: (() -> Unit)?,
    leave: () -> Unit,
    open: (String) -> Unit,
) {
    val sessions = machine.sessions ?: return
    val book = sessions.mcp
    val mcp = sessions.mcpList()
    val server = mcp?.servers?.find { it.id == id }
    val connected = machine.state() is MachineState.Connected
    var removing by rememberSaveable { mutableStateOf(false) }
    if (server == null) {
        Page("MCP server", back) {
            Quiet(LineIcons.plug, "This server is no longer on ${sessions.name}.")
        }
        return
    }
    val free = connected && !book.busy(id)
    DisposableEffect(book, id) { onDispose { book.forget(id) } }
    Page(
        server.name,
        back,
        Modifier.testTag("mcp-server"),
        actions =
            listOf(
                HeaderAction(LineIcons.pencil, "Edit", "mcp-edit", free) { open("$MCP_EDIT/$id") }
            ),
        detail = ofComputer(machine, machines),
    ) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(top = 12.dp, bottom = 16.dp)
        ) {
            if (!connected)
                Caption(
                    "Not connected to ${sessions.name}.",
                    Modifier.padding(horizontal = besideRow, vertical = 8.dp),
                )
            book.problem(id)?.let {
                Box(Modifier.padding(horizontal = besideRow, vertical = 8.dp)) {
                    McpProblem(it, book.machine)
                }
            }
            book.moveNotice(id)?.let { Caption(it, Modifier.padding(horizontal = besideRow)) }
            What(server)
            SignInAndKeys(book, server, sessions.name, free)
            WhoGetsIt(sessions, mcp, server, free)
            machine.mcpHub(machines)?.let {
                if (it.isHub) SharedFromHere(it, server, connected, open)
                else ToTheHub(it, server, connected, open)
            }
            Box(Modifier.padding(horizontal = besideRow, vertical = 20.dp)) {
                Action("Remove…", "mcp-remove", enabled = free, look = Look.DANGER) {
                    removing = true
                }
            }
        }
    }
    if (removing)
        RemoveDialog(server, free, { removing = false }) {
            book.remove(server)
            leave()
        }
}

@Composable
internal fun What(server: McpServer) {
    when (val transport = server.transport) {
        is McpTransport.Remote ->
            InfoRow("Address", transport.url.oneLine().marked(), "mcp-address")
        is McpTransport.Program -> {
            InfoRow("Program", transport.command.oneLine().marked(), "mcp-command")
            if (transport.args.isNotEmpty())
                InfoRow(
                    "Arguments",
                    transport.args.joinToString("\n") { it.oneLine().marked() },
                    "mcp-arguments",
                )
        }
    }
}

@Composable
private fun SignInAndKeys(book: McpBook, server: McpServer, computer: String, free: Boolean) {
    val transport = server.transport
    val signIn = transport is McpTransport.Remote && transport.signIn
    val signedIn = signIn && server.status == McpStatus.OK
    var leaving by rememberSaveable(signedIn) { mutableStateOf(false) }
    val keys = transport.keys()
    if (signIn) {
        Group("Sign-in")
        val status = server.status
        RowText(
            when (status) {
                McpStatus.OK -> "Signed in"
                McpStatus.NEEDS_SIGN_IN -> "Signed out"
                McpStatus.NEEDS_SECRET -> "Add the key to check sign-in."
                null -> "Sign-in status unknown."
            },
            Modifier.padding(horizontal = besideRow, vertical = 8.dp),
            "For all agents on $computer",
        )
        Box(Modifier.padding(horizontal = besideRow)) {
            if (status == McpStatus.NEEDS_SIGN_IN)
                Action("Sign in", "mcp-sign-in", enabled = free, look = Look.FILLED) {
                    book.signIn.start(server)
                }
            else if (signedIn)
                Action("Sign out…", "mcp-sign-out", enabled = free) { leaving = true }
        }
    }
    if (keys.isNotEmpty()) {
        Group(if (keys.size == 1) "Key" else "Keys")
        for (slot in keys) NavRow(
            slot.key.title(),
            "mcp-key-${slot.key.name}",
            value = if (slot.set) "Saved" else "Not saved",
            enabled = free,
            trailing = { RowEnd() },
        ) {
            book.entering = McpEntry(server.id, slot.key)
        }
    }
    if (signedIn && leaving)
        AlertDialog(
            onDismissRequest = { leaving = false },
            title = { Text("Sign out of ${server.name}?") },
            text = {
                Text("This is for all agents on $computer. Keys you typed stay saved.")
            },
            confirmButton = {
                Action("Sign out", "mcp-confirm-sign-out", look = Look.FILLED) {
                    leaving = false
                    book.signOut(server)
                }
            },
            dismissButton = { Action("Cancel", "mcp-cancel-sign-out") { leaving = false } },
        )
}

private fun Boolean?.words() =
    when (this) {
        null -> "As usual"
        true -> "On"
        false -> "Off"
    }

private const val PICK_PROJECT = "pick"

internal class Chooser(val scope: McpScope, val id: String, val name: String) {
    val key
        get() = "${scope.wire}/$id"
}

internal fun DirectorySnapshot.projectChoosers() =
    projects().map {
        Chooser(McpScope.PROJECT, it.id, it.data.name.marked())
    }

/** The agents that can use these servers, and those [chosen] before by their id. */
@Composable
internal fun MachineSessions.agentChoosers(chosen: (String) -> Boolean) =
    agents.cached
        .filter { chosen(it.id) || it.mcpServers != false && it.state != AgentState.MISSING }
        .map { Chooser(McpScope.AGENT, it.id, it.displayName.marked()) }

@Composable
private fun WhoGetsIt(
    sessions: MachineSessions,
    mcp: EntityData.Mcp,
    server: McpServer,
    free: Boolean,
) {
    val book = sessions.mcp
    val directory by sessions.link.directory.snapshot.collectAsState()
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    val projects = directory.projectChoosers()
    val chosen = mcp.choices(server.id).map { it.scope to it.id }.toSet()
    val agents = sessions.agentChoosers { McpScope.AGENT to it in chosen }
    Group("Who gets it")
    SwitchRow(
        "On for every session",
        "mcp-every",
        server.enabled,
        enabled = free,
    ) {
        book.enable(server, it)
    }
    @Composable
    fun Choice(who: Chooser) =
        NavRow(
            who.name,
            "mcp-${who.scope.wire}-${who.id}",
            value = mcp.choice(server.id, who.scope, who.id).words(),
            enabled = free,
            trailing = { RowEnd() },
        ) {
            sheet = who.key
        }
    if (agents.isNotEmpty()) Group("By agent")
    for (agent in agents) Choice(agent)
    if (projects.isNotEmpty()) {
        Group("By folder")
        for (project in projects) if (project.scope to project.id in chosen) Choice(project)
        if (projects.any { it.scope to it.id !in chosen })
            NavRow(
                "Choose for a folder",
                "mcp-pick-project",
                enabled = free,
                trailing = { RowEnd() },
            ) {
                sheet = PICK_PROJECT
            }
    }
    if (agents.isNotEmpty() || projects.isNotEmpty())
        Caption(
            "Off for the folder or the agent always wins. Trust and permissions still apply.",
            Modifier.padding(horizontal = besideRow, vertical = 8.dp),
        )
    val close = { sheet = null }
    if (sheet == PICK_PROJECT)
        Sheet("Choose a folder", close) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
                for (project in projects) if (project.scope to project.id !in chosen)
                    Option(project.name, "mcp-pick-${project.id}", false) { sheet = project.key }
            }
        }
    (agents + projects)
        .find { it.key == sheet }
        ?.let { who ->
            val now = mcp.choice(server.id, who.scope, who.id)
            Sheet("${server.name} for ${who.name}", close) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
                    for ((on, detail) in
                        listOf(
                            null to
                                if (server.enabled) "On, as for every session"
                                else "Off, as for every session",
                            true to null,
                            false to null,
                        )) Option(on.words(), "mcp-choice-$on", now == on, detail = detail) {
                        close()
                        if (now != on) book.choose(server, who.scope, who.id, on)
                    }
                }
            }
        }
}
