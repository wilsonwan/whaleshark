package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.hub.HubComputers
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** The hub of this phone, or null in a preview without one. */
internal val LocalHub = staticCompositionLocalOf<HubOwner?> { null }

/**
 * A server of the hub that a computer may use. [server] is null while the hub's list is unknown.
 */
internal data class McpHubRow(
    val id: String,
    val name: String,
    val status: McpStatus?,
    /** Switched off in the list of the hub, for every computer. */
    val off: Boolean,
    /** A server of the computer itself has or had the name that agents would see. */
    val taken: Boolean,
    val shared: SharedMcp? = null,
    val server: McpServer? = null,
) {
    val shown
        get() = HubMcp.PREFIX + name
}

/** A computer and the hub it uses, as far as MCP servers go. */
internal class McpHub(
    val computer: NamedComputer,
    val hub: NamedComputer,
    /** The connection of this phone to the hub, if it has one. */
    val machine: Machine?,
    /** The list of the hub itself, while this phone knows it. */
    val list: List<McpServer>?,
    /** Null while the servers of the hub cannot be changed from this phone. */
    val shared: List<SharedMcp>?,
    /** The other computers that joined, as the hub says. */
    val members: List<NamedComputer>,
    /** Why the servers of the hub cannot be changed here, in a sentence. */
    val problem: String?,
    val old: String?,
    val here: HubMcpHere?,
    val nameOf: (String) -> String,
) {
    val isHub
        get() = computer.computer == hub.computer

    fun shared(server: String) = shared?.find { it.server == server }

    fun moveKey(server: String) = "${computer.computer}/$server"

    fun moved(server: String) = here?.moved?.find { it.server == server }

    fun leavesOut(server: String, scope: McpScope? = null, id: String? = null) =
        here?.out.orEmpty().any { it == HubMcpOut(server, scope, id) }

    /** What the computer may use. Without the hub, as the computer last heard of it. */
    fun rows(own: List<McpServer>): List<McpHubRow> {
        fun taken(id: String, name: String) =
            here?.servers.orEmpty().any { it.id == id && it.taken } ||
                own.any { it.name == HubMcp.PREFIX + name }
        if (shared == null || list == null)
            return here?.servers.orEmpty().map {
                McpHubRow(it.id, it.name, it.status, off = false, taken(it.id, it.name))
            }
        return shared.mapNotNull { share ->
            val server = list.find { it.id == share.server }
            if (server == null || share.computers?.contains(computer.computer) == false) null
            else
                McpHubRow(
                    server.id,
                    server.name,
                    server.status,
                    !server.enabled,
                    taken(server.id, server.name),
                    share,
                    server,
                )
        }
    }
}

/** Null when [computer] uses no hub that is used on this phone, or while that is not known. */
internal fun mcpHub(
    used: String?,
    computer: NamedComputer,
    machine: Machine?,
    list: List<McpServer>?,
    picture: HubPicture,
    known: (String) -> String?,
): McpHub? {
    val own = picture.states[computer.computer]
    if (used == null || own?.hub != used) return null
    val state = picture.states[used]
    val members = state?.members.orEmpty()
    val nameOf = { id: String ->
        known(id) ?: members.find { it.computer == id }?.name ?: "another computer"
    }
    val hub = NamedComputer(used, nameOf(used))
    val problem =
        when {
            state == null ->
                "This phone is not connected to ${hub.name}, which is the hub. Connect to it to change the MCP servers there."
            used !in picture.withMcp ->
                "The server on ${hub.name} is too old to run MCP servers on the hub."
            computer.computer !in picture.withMcp ->
                "The server on ${computer.name} is too old to use the MCP servers of the hub."
            else -> null
        }
    val old = listOf(used, computer.computer).firstOrNull { it !in picture.withMcp }
    return McpHub(
        computer,
        hub,
        machine,
        list,
        state?.mcp.takeIf { problem == null },
        members.map { NamedComputer(it.computer, nameOf(it.computer)) },
        problem,
        old.takeIf { state != null },
        own.mcpHere,
        nameOf,
    )
}

@Composable
internal fun McpBook.moveNotice(server: String): String? {
    val owner = LocalHub.current ?: return null
    val picture by owner.computers.picture.collectAsState()
    val here = picture.states[owner.computerOf(machine.machineId)]?.mcpHere ?: return null
    return when (server) {
        in here.review -> "This server changed. The move stopped. Review the copy on the hub."
        in here.suppressed -> "Off here, even for folders set to On."
        else -> null
    }
}

/** The hub that this computer uses. */
@Composable
internal fun Machine.mcpHub(machines: List<Machine>): McpHub? {
    val owner = LocalHub.current ?: return null
    val chosen by owner.choice.state.collectAsState()
    val picture by owner.computers.picture.collectAsState()
    val listed by LocalSharers.current.settings.computers.entries.collectAsState()
    val hub = machines.find { it.serverId != null && it.serverId == chosen.used }
    val list = hub?.sessions?.let { key(it) { it.mcpList() } }?.servers
    return mcpHub(chosen.used, NamedComputer(serverId ?: return null, name), hub, list, picture) {
        owner.nameOf(it, listed)
    }
}

/** What is being changed, and what went wrong last. A place is named by whoever shows it. */
internal class Changes(private val scope: CoroutineScope) {
    private data class Problem(val place: String, val message: String)

    private val changing = mutableStateSetOf<String>()
    private var problem by mutableStateOf<Problem?>(null)

    fun busy(place: String) = place in changing

    fun problem(place: String) = problem?.takeIf { it.place == place }?.message

    fun fail(place: String, message: String) {
        problem = Problem(place, message)
    }

    fun forget(place: String) {
        if (problem?.place == place) problem = null
    }

    fun <T> run(place: String, done: (T) -> Unit = {}, run: suspend () -> SessionResult<T>) {
        if (!changing.add(place)) return
        problem = null
        scope.launch {
            val result =
                try {
                    run()
                } finally {
                    changing.remove(place)
                }
            when (result) {
                is SessionResult.Failure -> fail(place, result.message)
                is SessionResult.Success -> done(result.value)
            }
        }
    }
}

/**
 * Changes the MCP servers that run on the hub. A place is the id of a server, the id of a computer
 * for [dismiss], or [ADD] or [HAND_OVER] for the page that is open.
 */
internal class HubMcpBook(
    private val computers: HubComputers,
    scope: CoroutineScope,
    private val app: () -> String,
) {
    val changes = Changes(scope)

    private fun change(server: String, computer: String, call: SessionCall<Unit>) =
        changes.run(server) { computers.changeMcp(computer, call) }

    fun leaveOut(place: McpHub, what: HubMcpOut, out: Boolean) =
        change(what.server, place.computer.computer, HubMcp.leaveOut(what, out))

    suspend fun shareImport(place: McpHub, server: McpServer) =
        computers.changeMcp(place.hub.computer, HubMcp.share(server.id, null, app())) is
            SessionResult.Success

    fun share(place: McpHub, server: String, with: List<String>?) =
        change(server, place.hub.computer, HubMcp.share(server, with, app()))

    /** Lets others use an own server of the hub for the first time. */
    fun handOver(place: McpHub, server: String, with: List<String>?, done: () -> Unit) =
        changes.run(HAND_OVER, { _: Unit -> done() }) {
            computers.changeMcp(place.hub.computer, HubMcp.share(server, with, app()))
        }

    fun keep(place: McpHub, server: String) =
        change(server, place.hub.computer, HubMcp.keep(server))

    fun stay(place: McpHub, server: String) =
        change(server, place.computer.computer, HubMcp.move(server, null))

    /** Says no more that [servers] ran on [computer] for the others while it was the hub. */
    fun dismiss(computer: String, servers: List<String>) =
        changes.run(computer) {
            servers.fold(SessionResult.Success(Unit) as SessionResult<Unit>) { before, server ->
                if (before is SessionResult.Failure) before
                else computers.changeMcp(computer, HubMcp.keep(server))
            }
        }

    fun add(
        place: McpHub,
        definition: McpDefinition,
        with: List<String>?,
        done: (McpServer) -> Unit,
    ) =
        changes.run(ADD, done) {
            val given = definition.copy(enabled = true)
            computers.changeMcp(place.hub.computer, HubMcp.add(given, with, app()))
        }

    /**
     * Adds [server] on the hub and tells its computer, which keeps its own until that one works.
     */
    fun move(
        place: McpHub,
        server: McpServer,
        name: String,
        with: List<String>?,
        done: (McpServer) -> Unit,
    ) =
        changes.run(HAND_OVER, done) {
            transfer(place, server, name, with, place.moveKey(server.id))
        }

    private suspend fun transfer(
        place: McpHub,
        server: McpServer,
        name: String,
        with: List<String>?,
        error: String,
    ): SessionResult<McpServer> {
        val given = McpDefinition(name, enabled = true, server.transport)
        val call = HubMcp.add(given, with, app(), moved = true)
        val added = computers.changeMcp(place.hub.computer, call)
        if (added is SessionResult.Success) {
            val move =
                HubMcp.move(
                    server.id,
                    added.value.id,
                    McpDefinition(server.name, server.enabled, server.transport),
                )
            if (computers.changeMcp(place.computer.computer, move) is SessionResult.Failure)
                changes.fail(
                    error,
                    "Added on the hub. Review both copies of ${server.name} before switching it off on ${place.computer.name}.",
                )
        }
        return added
    }

    fun moveAll(moves: List<Pair<McpHub, McpServer>>) =
        changes.run(ALL) {
            for ((place, server) in moves) {
                val result =
                    if (place.isHub)
                        computers.changeMcp(
                            place.hub.computer,
                            HubMcp.share(server.id, null, app()),
                        )
                    else transfer(place, server, server.name, null, ALL)
                if (result is SessionResult.Failure)
                    return@run SessionResult.Failure(
                        "${server.name} on ${place.computer.name}. ${result.message}"
                    )
                if (changes.problem(ALL) != null) break
            }
            SessionResult.Success(Unit)
        }

    companion object {
        const val ALL = "move-all"
        const val ADD = "add"
        const val HAND_OVER = "hand-over"
    }
}

/** Whether an agent names a tool of [server]. Each agent joins the two names in its own way. */
internal fun isToolOf(tool: String, server: String) =
    listOf("mcp__${server}__", "${server}__", "$server.", "$server/", "$server:").any {
        tool.startsWith(it)
    }

/** Says that a [tool] an agent asks for belongs to an MCP server on the hub. */
@Composable
internal fun RunsOnHub(tool: String, connection: String) {
    val owner = LocalHub.current ?: return
    val chosen by owner.choice.state.collectAsState()
    val picture by owner.computers.picture.collectAsState()
    val hub = chosen.used ?: return
    val here = picture.states[owner.computerOf(connection)]?.mcpHere ?: return
    val server =
        here.servers.find { !it.taken && isToolOf(tool, HubMcp.PREFIX + it.name) } ?: return
    val name = owner.nameOf(hub)?.let { ", $it" }.orEmpty()
    Explained(
        "The MCP server ${HubMcp.PREFIX}${server.name} runs on the hub$name. It gets what is above."
    )
}
