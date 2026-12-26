package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.mcp.need
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The page of a server that runs on the hub, for a computer that joined. */
internal const val MCP_HUB = "mcp-hub"
/** The page that moves a server to the hub, or lets others use one of the hub. */
internal const val MCP_TO_HUB = "mcp-to-hub"

private const val MINUTE = 60_000L
private val side = Modifier.fillMaxWidth().padding(horizontal = 20.dp)
private val line = side.padding(vertical = 4.dp)

@Composable
private fun Line(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.then(line), style = MaterialTheme.typography.bodyMedium)

/** What a person has to know before a server runs on the hub. */
@Composable
internal fun HubSees(hub: String, program: Boolean) {
    Caption(
        "The hub, $hub, sees what agents send to this server and what it returns. Its key and its sign-in stay on $hub.",
        side,
    )
    if (program) Caption("The program runs on $hub with the rights of your account there.", side)
}

/** Which of the computers that joined may use a server. A null [value] stands for every one. */
@Composable
internal fun WhoMayUse(
    members: List<NamedComputer>,
    value: List<String>?,
    enabled: Boolean,
    change: (List<String>?) -> Unit,
) {
    Column {
        Group("Computers that can use it")
        Segments(
            listOf(
                Segment("Every computer", "mcp-hub-every"),
                Segment("Chosen ones", "mcp-hub-chosen"),
            ),
            if (value == null) 0 else 1,
            side.padding(vertical = 4.dp),
            enabled = enabled,
        ) {
            if ((it == 0) != (value == null))
                change(if (it == 0) null else members.map { one -> one.computer })
        }
        Caption(
            if (value == null) "Every computer that uses the hub, also one that joins later."
            else "A computer that joins later cannot use it until you choose it here.",
            line,
        )
        if (value != null)
            for ((id, name) in members) Row(
                Modifier.fillMaxWidth()
                    .toggleable(id in value, enabled = enabled, role = Role.Checkbox) {
                        change(if (it) value + id else value - id)
                    }
                    .testTag("mcp-hub-may-$id")
                    .heightIn(min = 56.dp)
                    .padding(horizontal = 20.dp, vertical = 8.dp),
                Arrangement.spacedBy(16.dp),
                Alignment.CenterVertically,
            ) {
                Checkbox(id in value, null, enabled = enabled)
                Text(name, style = MaterialTheme.typography.bodyLarge)
            }
    }
}

@Composable
private fun LastUsed(place: McpHub, shared: SharedMcp) {
    val now = clock(MINUTE)
    Group("Last used")
    if (shared.uses.isEmpty()) Line("Not yet")
    for ((computer, at) in shared.uses) InfoRow(
        place.nameOf(computer),
        since(at, now),
        "mcp-hub-used-$computer",
    )
}

/** Who may use a server of the hub, and who did. A change counts at once. */
@Composable
private fun Sharing(book: HubMcpBook, place: McpHub, shared: SharedMcp) {
    WhoMayUse(place.members, shared.computers, !book.changes.busy(shared.server)) {
        book.share(place, shared.server, it)
    }
    LastUsed(place, shared)
}

private class Inventory(
    val machine: Machine,
    val place: McpHub?,
    val servers: List<McpServer>,
    val connected: Boolean,
)

@Composable
internal fun HubList(
    owner: HubOwner,
    used: String,
    machines: List<Machine>,
    back: (() -> Unit)?,
    open: (Machine, String) -> Unit,
) {
    val all = machines.map { machine ->
        key(machine.entry.id) {
            Inventory(
                machine,
                machine.mcpHub(machines),
                machine.sessions?.mcpList()?.servers.orEmpty(),
                machine.state() is MachineState.Connected,
            )
        }
    }
    val hub = all.find { it.machine.serverId == used }
    val name = owner.nameOf(used) ?: "the hub"
    val place = hub?.place
    val shared = place?.shared?.takeIf { hub.connected && place.list != null }
    val ready = shared != null
    val room = ready && hub.servers.size < MAX_MCP_SERVERS
    var last by remember(used) { mutableStateOf(emptyList<String>()) }
    if (ready) SideEffect { last = hub.servers.map { it.name } }
    val local =
        all.associateWith { item ->
                if (item != hub) item.servers
                else
                    item.servers.filter { server ->
                        shared?.none { it.server == server.id } == true
                    }
            }
            .filterValues { it.isNotEmpty() }
    val moves = local.flatMap { (item, servers) ->
        val from = item.place
        if (!ready || !item.connected || from == null || from.problem != null) emptyList()
        else servers.filter { from.moved(it.id) == null }.map { from to it }
    }
    val actions =
        if (!ready) emptyList()
        else
            listOf(
                HeaderAction(LineIcons.plus, "Add a server", "mcp-add", true) {
                    open(hub.machine, MCP_ADD)
                }
            )
    Page("MCP servers", back, Modifier.testTag("mcp"), actions = actions) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            if (ready) Line("They run on $name, for all your computers.")
            else {
                Line(
                    place?.problem
                        ?: "This phone is not connected to $name, which is the hub. Showing the last known servers."
                )
                place?.old?.let { old -> UpdateHere({ it.serverId == old }, side) }
                if (hub?.servers.isNullOrEmpty()) for (server in last) Line(server)
            }
            if (hub != null) {
                val visible =
                    hub.servers.filter { server ->
                        shared == null || shared.any { it.server == server.id }
                    }
                for (server in visible) key(server.id) {
                    if (hub.connected)
                        McpRow(hub.machine.sessions!!.mcp, server, true, place) {
                            open(hub.machine, "$MCP_SERVER/${server.id}")
                        }
                    else Line(server.name)
                }
                if (ready && visible.isEmpty()) Line("No shared servers yet.")
                if (room)
                    NavRow("Import servers", "mcp-import", trailing = { RowEnd() }) {
                        open(hub.machine, MCP_IMPORT)
                    }
                else if (ready)
                    Line("The hub is full. Choose another computer under More when adding.")
            }
            owner.mcp.changes.problem(HubMcpBook.ALL)?.let { Line(it) }
            if (local.isNotEmpty()) {
                Group("Only on one computer")
                if (moves.isNotEmpty()) MoveAll(owner.mcp, name, moves)
                for ((item, servers) in local) key(item.machine.entry.id) {
                    val machine = item.machine
                    Group(if (item.connected) machine.name else "${machine.name} (offline)")
                    RanForOthers(machine, servers, item == hub)
                    for (server in servers) key(server.id) {
                        McpRow(machine.sessions!!.mcp, server, item.connected, item.place) {
                            open(machine, "$MCP_SERVER/${server.id}")
                        }
                        item.place?.let { from ->
                            owner.mcp.changes.problem(from.moveKey(server.id))?.let { Line(it) }
                        }
                        if (moves.any { it.first === item.place && it.second == server })
                            Box(side) {
                                Action(
                                    "Move to the hub",
                                    "mcp-move-${machine.entry.id}-${server.id}",
                                ) {
                                    open(machine, "$MCP_TO_HUB/${server.id}")
                                }
                            }
                    }
                }
            }
            for (item in all) key(item.machine.entry.id) {
                MemberServers(item, ready, open)
            }
        }
    }
}

@Composable
private fun MemberServers(
    item: Inventory,
    ready: Boolean,
    open: (Machine, String) -> Unit,
) {
    val member = item.place ?: return
    if (member.isHub) return
    val rows = member.rows(item.servers)
    if (rows.isEmpty() && member.here?.message == null && member.old == null) return
    var expanded by rememberSaveable { mutableStateOf(false) }
    if (ready)
        Box(side) {
            DetailsToggle(
                "Use on ${item.machine.name}",
                "mcp-use-${item.machine.entry.id}",
                expanded,
            ) {
                expanded = !expanded
            }
        }
    else Group("Last known on ${item.machine.name}")
    if (!ready || expanded) {
        (member.problem.takeIf { ready } ?: member.here?.message)?.let { Line(it) }
        for (row in rows) key(row.id) {
            HubRow(member, row, item.connected) {
                open(item.machine, "$MCP_HUB/${row.id}")
            }
        }
    }
}

@Composable
private fun MoveAll(book: HubMcpBook, hub: String, moves: List<Pair<McpHub, McpServer>>) {
    val listed = moves.map { (place, server) -> server.name + " · " + place.computer.name }
    val busy = book.changes.busy(HubMcpBook.ALL)
    var review by
        remember(hub, moves.map { it.first.computer.computer to it.second }) {
            mutableStateOf(false)
        }
    Box(side) {
        Action("Move all to the hub", "mcp-all", enabled = !busy) { review = true }
    }
    if (review)
        AlertDialog(
            onDismissRequest = { review = false },
            title = { Text("Move to $hub?") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                    Text("Share these servers with every computer. Programs run as you on $hub.")
                    Text(
                        "Keys, sign-ins and folder or agent choices stay behind. Each original stays on until its copy works."
                    )
                    for (item in listed) Text(item)
                }
            },
            confirmButton = {
                Action("Move", "mcp-all-confirm", enabled = !busy) {
                    review = false
                    book.moveAll(moves)
                }
            },
            dismissButton = { Action("Cancel", "mcp-all-cancel") { review = false } },
        )
}

private fun McpHubRow.notes(place: McpHub) =
    listOfNotNull(
        "Agents do not get it here, because a server of ${place.computer.name} itself has or had the name $shown. Give it another name on ${place.hub.name} to use it here."
            .takeIf { taken },
        "It is switched off on ${place.hub.name}.".takeIf { off },
    )

private fun McpStatus?.words() =
    when (this) {
        McpStatus.NEEDS_SECRET -> "Needs a key"
        McpStatus.NEEDS_SIGN_IN -> "Signed out"
        else -> null
    }

/** Offers to enter the key or to sign in on the hub, from any computer. */
@Composable
private fun Solve(place: McpHub, row: McpHubRow) {
    val server = row.server ?: return
    val need = server.need ?: return
    val sessions = place.machine?.sessions ?: return
    Action(
        "${need.button} on ${place.hub.name}",
        "mcp-hub-solve-${row.id}",
        Modifier.semantics {
            contentDescription = "${need.button} on ${place.hub.name} for ${row.name}"
        },
        enabled = !sessions.mcp.busy(row.id),
        look = Look.TONAL,
    ) {
        sessions.mcp.solve(server)
    }
    sessions.mcp.problem(row.id)?.let { McpProblem(it, sessions) }
}

@Composable
private fun HubRow(place: McpHub, row: McpHubRow, connected: Boolean, open: () -> Unit) {
    val book = LocalHub.current?.mcp ?: return
    val now = clock(MINUTE)
    val on = !place.leavesOut(row.id)
    val free = connected && !book.changes.busy(row.id)
    val last = row.shared?.uses?.find { it.computer == place.computer.computer }
    Column(side.padding(vertical = 6.dp)) {
        Row(Modifier, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Column(
                Modifier.weight(1f)
                    .heightIn(min = touchTarget)
                    .clickable(onClickLabel = "Open", role = Role.Button, onClick = open)
                    .testTag("mcp-hub-${row.id}")
                    .semantics(mergeDescendants = true) {},
                Arrangement.Center,
            ) {
                Text(row.shown, style = MaterialTheme.typography.bodyLarge)
                Text(
                    last?.let { "Last used here ${since(it.at, now)}" } ?: "Not used here yet",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
                row.status.words()?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            }
            Box(
                Modifier.toggleable(on, enabled = free, role = Role.Switch) {
                        book.leaveOut(place, HubMcpOut(row.id, null, null), !it)
                    }
                    .testTag("mcp-hub-on-${row.id}")
                    .semantics {
                        contentDescription = "Use ${row.shown} on ${place.computer.name}"
                    }
                    .sizeIn(minWidth = touchTarget, minHeight = touchTarget),
                Alignment.Center,
            ) {
                Switch(on, null, enabled = free)
            }
        }
        Solve(place, row)
        for (note in row.notes(place)) Caption(note)
        book.changes.problem(row.id)?.let { MessageLine(it) }
    }
}

/** A server that runs on the hub, as it stands on a computer that joined. */
@Composable
internal fun McpOnHubPage(
    machine: Machine,
    machines: List<Machine>,
    id: String,
    back: (() -> Unit)?,
    showOnHub: (hub: Machine) -> Unit,
) {
    val sessions = machine.sessions ?: return
    val book = LocalHub.current?.mcp ?: return
    val place = machine.mcpHub(machines)
    val row = place?.rows(sessions.mcpList()?.servers.orEmpty())?.find { it.id == id }
    if (place == null || row == null) {
        Page("MCP server", back) {
            Quiet(LineIcons.plug, "${sessions.name} does not get this server from the hub now.")
        }
        return
    }
    val free = machine.state() is MachineState.Connected && !book.changes.busy(id)
    DisposableEffect(book, id) { onDispose { book.changes.forget(id) } }
    Page(
        row.shown,
        back,
        Modifier.testTag("mcp-hub-server"),
        detail = ofComputer(machine, machines),
    ) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(top = 12.dp, bottom = 16.dp)
        ) {
            Line("Runs on ${place.hub.name}")
            for (note in listOfNotNull(place.problem) + row.notes(place)) Line(note)
            place.old?.let { old ->
                UpdateHere({ it.serverId == old }, Modifier.padding(horizontal = 20.dp))
            }
            Column(line) {
                row.status.words()?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                Solve(place, row)
                book.changes.problem(id)?.let { MessageLine(it) }
            }
            LeaveOut(sessions, place, row, free)
            row.shared?.let { Sharing(book, place, it) }
            val hub = place.machine
            if (row.server != null && hub != null)
                Box(side.padding(top = 20.dp)) {
                    Action("Open on ${place.hub.name}", "mcp-hub-open") { showOnHub(hub) }
                }
        }
    }
}

@Composable
private fun LeaveOut(sessions: MachineSessions, place: McpHub, row: McpHubRow, free: Boolean) {
    val book = LocalHub.current?.mcp ?: return
    val directory by sessions.link.directory.snapshot.collectAsState()
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    val projects = directory.projectChoosers()
    val agents = sessions.agentChoosers { place.leavesOut(row.id, McpScope.AGENT, it) }
    SwitchRow(
        "Use it on ${place.computer.name}",
        "mcp-hub-here",
        !place.leavesOut(row.id),
        enabled = free,
    ) {
        book.leaveOut(place, HubMcpOut(row.id, null, null), !it)
    }
    @Composable
    fun Choices(title: String, all: List<Chooser>) {
        if (all.isEmpty()) return
        Group(title)
        for (who in all) NavRow(
            who.name,
            "mcp-hub-${who.scope.wire}-${who.id}",
            value = if (place.leavesOut(row.id, who.scope, who.id)) "Off" else "As usual",
            enabled = free,
            trailing = { RowEnd() },
        ) {
            sheet = who.key
        }
    }
    Choices("By agent", agents)
    Choices("By folder", projects)
    val who = (agents + projects).find { it.key == sheet } ?: return
    val out = place.leavesOut(row.id, who.scope, who.id)
    val close = { sheet = null }
    Sheet("${row.shown} for ${who.name}", close) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            for (off in listOf(false, true)) Option(
                if (off) "Off" else "As usual",
                "mcp-hub-choice-${if (off) "off" else "usual"}",
                out == off,
            ) {
                close()
                if (out != off) book.leaveOut(place, HubMcpOut(row.id, who.scope, who.id), off)
            }
        }
    }
}

/** How a server of the hub's own list stands with the other computers. */
@Composable
internal fun SharedFromHere(
    place: McpHub,
    server: McpServer,
    connected: Boolean,
    open: (String) -> Unit,
) {
    val book = LocalHub.current?.mcp ?: return
    if (place.shared == null) return
    val shared = place.shared(server.id)
    val free = connected && !book.changes.busy(server.id)
    if (shared == null) {
        Group("Your other computers")
        Column(line) {
            Action("Let other computers use it…", "mcp-hub-share", enabled = free) {
                open("$MCP_TO_HUB/${server.id}")
            }
        }
        return
    }
    if (!server.enabled)
        Line("No other computer gets it while it is not on for every session here.")
    Sharing(book, place, shared)
    Column(side.padding(top = 12.dp)) {
        Action("Only for ${place.hub.name} again", "mcp-hub-keep", enabled = free) {
            book.keep(place, server.id)
        }
        book.changes.problem(server.id)?.let { MessageLine(it) }
    }
}

/** Offers to move a server of a computer that joined, or says how the move stands. */
@Composable
internal fun ToTheHub(
    place: McpHub,
    server: McpServer,
    connected: Boolean,
    open: (String) -> Unit,
) {
    val book = LocalHub.current?.mcp ?: return
    val moved = place.moved(server.id)
    if (moved == null && place.problem != null) return
    val free = connected && !book.changes.busy(server.id)
    Group("The hub")
    if (moved != null) Line(moved.words())
    Column(line) {
        if (moved == null)
            Action("Move to the hub…", "mcp-move", enabled = free) {
                open("$MCP_TO_HUB/${server.id}")
            }
        else if (!moved.done)
            Action("Do not move", "mcp-stay", enabled = free) { book.stay(place, server.id) }
        book.changes.problem(server.id)?.let { MessageLine(it) }
        book.changes.problem(place.moveKey(server.id))?.let { MessageLine(it) }
    }
}

internal fun HubMcpMoved.words() =
    if (done) "Off here, because it runs on the hub now. Remove it when you no longer need it here."
    else "It moves to the hub. It stays on here until the one on the hub works."

/** The servers that ran here for the other computers before another hub was chosen. */
@Composable
internal fun RanForOthers(machine: Machine, own: List<McpServer>, isHub: Boolean) {
    val owner = LocalHub.current ?: return
    val picture by owner.computers.picture.collectAsState()
    val computer = machine.serverId ?: return
    val before = picture.states[computer]?.mcpBefore.orEmpty()
    val names = before.mapNotNull { id -> own.find { it.id == id }?.name }
    if (names.isEmpty()) return
    val one = names.size == 1
    val them = if (one) "it" else "them"
    val listed =
        if (one) names.single() else "${names.dropLast(1).joinToString()} and ${names.last()}"
    Column(line.testTag("mcp-before")) {
        Text(
            "$listed ran on the hub for your other computers and ${if (one) "is" else "are"} only for ${machine.name} now. " +
                if (isHub) "Open $them here to let the others use $them again."
                else "Set $them up on the new hub if the others need $them.",
            style = MaterialTheme.typography.bodyMedium,
        )
        Action(
            "OK",
            "mcp-before-ok",
            enabled = !owner.mcp.changes.busy(computer),
        ) {
            owner.mcp.dismiss(computer, before)
        }
        owner.mcp.changes.problem(computer)?.let { MessageLine(it) }
    }
}

/** Lets the other computers use a server: one of the hub's own list, or one that moves there. */
@Composable
internal fun McpToHubPage(
    machine: Machine,
    machines: List<Machine>,
    id: String,
    back: (() -> Unit)?,
    leave: () -> Unit,
) {
    val sessions = machine.sessions ?: return
    val book = LocalHub.current?.mcp ?: return
    val place = machine.mcpHub(machines)
    val server = sessions.mcpList()?.servers?.find { it.id == id }
    if (place == null || server == null || place.problem != null) {
        Page("MCP server", back) {
            Quiet(
                LineIcons.plug,
                place?.problem
                    ?: if (server == null) "This server is no longer on ${sessions.name}."
                    else "${sessions.name} uses no hub now.",
            )
        }
        return
    }
    var name by rememberSaveable { mutableStateOf(server.name.take(HubMcp.MAX_NAME_LENGTH)) }
    var chosen by rememberSaveable { mutableStateOf<List<String>?>(null) }
    val busy = book.changes.busy(HubMcpBook.HAND_OVER)
    val nameProblem = if (place.isHub) null else hubNameProblem(name.trim(), place.list)
    val hub = place.hub.name
    DisposableEffect(book) { onDispose { book.changes.forget(HubMcpBook.HAND_OVER) } }
    fun send() {
        if (place.isHub) book.handOver(place, id, chosen, leave)
        else
            book.move(place, server, name.trim(), chosen) {
                leave()
                place.machine?.sessions?.mcp?.offer(it)
            }
    }
    Page(
        if (place.isHub) "Let others use ${server.name}" else "Move ${server.name}",
        back,
        Modifier.testTag("mcp-to-hub"),
        detail = ofComputer(machine, machines),
        bottom = {
            Column(side.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
                book.changes.problem(HubMcpBook.HAND_OVER)?.let { MessageLine(it) }
                Action(
                    when {
                        busy -> "Saving…"
                        place.isHub -> "Let them use it"
                        else -> "Move to the hub"
                    },
                    "mcp-to-hub-save",
                    Modifier.fillMaxWidth(),
                    enabled = !busy && nameProblem == null,
                    look = Look.FILLED,
                    onClick = ::send,
                )
            }
        },
    ) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            What(server)
            HubSees(hub, server.transport is McpTransport.Program)
            if (!place.isHub) {
                for (need in server.transport.staysBehind()) Line(need)
                Line(
                    "Every session on the computers below gets it. What you chose here for folders and agents does not move."
                )
                OutlinedTextField(
                    name,
                    { name = it },
                    side.testTag("mcp-hub-name"),
                    enabled = !busy,
                    label = { Text("Name on the hub") },
                    supportingText = { Text(nameProblem ?: HUB_NAME) },
                    isError = nameProblem != null,
                    singleLine = true,
                    keyboardOptions =
                        KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false),
                )
            }
            WhoMayUse(place.members, chosen, !busy) { chosen = it }
        }
    }
}

internal const val HUB_NAME = "Agents see it with ${HubMcp.PREFIX} in front of its name."

/** What is wrong with a [name] for a server on the hub, next to the ones in [list]. */
internal fun hubNameProblem(name: String, list: List<McpServer>?) =
    when {
        !validMcpName(name) || name.length > HubMcp.MAX_NAME_LENGTH ->
            "Use 1 to ${HubMcp.MAX_NAME_LENGTH} lower-case letters, digits, - or _, starting with a letter."
        list.orEmpty().any { it.name == name } -> "Another server on the hub has this name."
        else -> null
    }

private fun McpTransport.staysBehind() =
    listOfNotNull(
        "Its key does not move. Enter it again there.".takeIf { secrets.isNotEmpty() },
        "Your sign-in does not move. Sign in again there."
            .takeIf { this is McpTransport.Remote && signIn },
    )
