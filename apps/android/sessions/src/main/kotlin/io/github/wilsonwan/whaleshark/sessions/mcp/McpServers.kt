package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.MCP_COMMAND_STARTUP
import io.github.wilsonwan.whaleshark.protocol.MCP_EDITS
import io.github.wilsonwan.whaleshark.protocol.McpDefinition
import io.github.wilsonwan.whaleshark.protocol.McpKey
import io.github.wilsonwan.whaleshark.protocol.McpMethods
import io.github.wilsonwan.whaleshark.protocol.McpScope
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpStatus
import io.github.wilsonwan.whaleshark.protocol.McpSwitch
import io.github.wilsonwan.whaleshark.protocol.McpTransport
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.addMcpServer
import io.github.wilsonwan.whaleshark.protocol.importMcpServers
import io.github.wilsonwan.whaleshark.protocol.mcpRepositoryFiles
import io.github.wilsonwan.whaleshark.protocol.removeMcpServer
import io.github.wilsonwan.whaleshark.protocol.scanMcpImports
import io.github.wilsonwan.whaleshark.protocol.setMcpSecret
import io.github.wilsonwan.whaleshark.protocol.setMcpSwitch
import io.github.wilsonwan.whaleshark.protocol.signOutOfMcp
import io.github.wilsonwan.whaleshark.protocol.updateMcpServer
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.withTimeoutOrNull

private val reconnectTime = 60.seconds
private val listTime = 3.seconds
private val scanTime = 135.seconds

const val TOO_OLD_FOR_MCP = "The server on this computer is too old to do this."

/** The machine's MCP servers, or null while they are not known and for an older server. */
fun DirectorySnapshot.mcp() = entities[EntityKey("mcp", "machine")]?.data as? EntityData.Mcp

/** One key of a server that the computer keeps, and whether it is there. */
data class McpKeySlot(val key: McpKey, val set: Boolean)

/** A client secret is optional, and all others have to be there before the server works. */
val McpKey.required
    get() = this != McpKey.ClientSecret

fun McpTransport.keys(): List<McpKeySlot> =
    when (this) {
        is McpTransport.Program -> secretEnv.map { McpKeySlot(McpKey.Variable(it.name), it.set) }
        is McpTransport.Remote ->
            secretHeaders.map { McpKeySlot(McpKey.Header(it.name), it.set) } +
                listOfNotNull(
                    McpKeySlot(McpKey.ClientSecret, clientSecretSet == true).takeIf {
                        signIn && clientId != null
                    }
                )
    }

/** What stands between a server and its first use, which one button solves. */
sealed interface McpNeed {
    data class Key(val key: McpKey) : McpNeed

    data object SignIn : McpNeed
}

val McpServer.need: McpNeed?
    get() =
        when (status) {
            McpStatus.NEEDS_SECRET ->
                transport.keys().find { it.key.required && !it.set }?.let { McpNeed.Key(it.key) }
            McpStatus.NEEDS_SIGN_IN -> McpNeed.SignIn
            else -> null
        }

/** Null when what holds for every session holds for [id] too. */
fun EntityData.Mcp.choice(server: String, scope: McpScope, id: String): Boolean? =
    switches.find { it.server == server && it.scope == scope && it.id == id }?.on

fun EntityData.Mcp.choices(server: String): List<McpSwitch> = switches.filter {
    it.server == server
}

/**
 * Changes to the servers of one computer. When a reply is lost, the list of the computer decides
 * whether the change was made, after waiting for the connection for up to a minute.
 */
class McpServers(private val link: MachineLink, private val actions: SessionActions) {
    private fun McpDefinition.forServer(source: Connected, guard: Boolean = false): McpDefinition {
        val program = transport as? McpTransport.Program ?: return this
        val startup =
            when {
                MCP_COMMAND_STARTUP !in source.features -> null
                guard -> program.startWithSession ?: false
                else -> program.startWithSession
            }
        return copy(transport = program.copy(startWithSession = startup))
    }

    suspend fun add(source: Connected, definition: McpDefinition): SessionResult<McpServer> =
        change(source, addMcpServer(definition.forServer(source))) { list ->
            list.servers.find { it.name == definition.name }
        }

    suspend fun enable(source: Connected, server: McpServer, on: Boolean): SessionResult<Unit> =
        change(source, updateMcpServer(server.id, enabled = on)) { list ->
                list.servers.find { it.id == server.id && it.enabled == on }
            }
            .done()

    suspend fun replace(
        source: Connected,
        old: McpServer,
        definition: McpDefinition,
    ): SessionResult<McpServer> {
        val current =
            link.directory.snapshot.value.mcp()?.servers?.find { it.id == old.id }
                ?: return Failure("This server is no longer here.")
        val before = old.draft().definition().forServer(source, guard = true)
        val now = current.draft().definition().forServer(source)
        val name = definition.name.takeUnless { it == before.name }
        val enabled = definition.enabled.takeUnless { it == before.enabled }
        val transport =
            definition.forServer(source).transport.takeUnless { it.sameSettings(before.transport) }
        fun matches(server: McpDefinition) =
            (name == null || server.name == name) &&
                (enabled == null || server.enabled == enabled) &&
                (transport == null || server.transport.sameSettings(transport))
        if (matches(now)) return Success(current)
        if (
            name != null && now.name != before.name && now.name != name ||
                transport != null &&
                    !now.transport.sameSettings(before.transport) &&
                    !now.transport.sameSettings(transport)
        )
            return Failure("This server changed elsewhere. Open it again.")
        val original = before.takeIf { MCP_EDITS in source.features }
        val call = updateMcpServer(old.id, name, enabled, transport, original)
        return change(source, call) { list ->
            list.servers.find {
                it.id == old.id && matches(it.draft().definition().forServer(source))
            }
        }
    }

    suspend fun remove(source: Connected, server: McpServer): SessionResult<Unit> {
        val reply =
            change(source, removeMcpServer(server.id)) { list ->
                Unit.takeIf { list.servers.none { it.id == server.id } }
            }
        return if (reply is Failure && reply.code == ErrorCodes.NOT_FOUND) Success(Unit) else reply
    }

    /** [value] is null to delete the key. */
    suspend fun setKey(
        source: Connected,
        server: McpServer,
        key: McpKey,
        value: String?,
    ): SessionResult<Unit> {
        val wasSet = server.transport.keys().any { it.key == key && it.set }
        val replaced = wasSet && value != null
        val call = setMcpSecret(server.id, key, value)
        if (!replaced)
            return change(source, call) { list ->
                val now = list.servers.find { it.id == server.id }
                Unit.takeIf {
                    now?.transport?.keys()?.any { it.key == key && it.set == (value != null) } ==
                        true
                }
            }
        val reply = actions.mcp(source, call)
        return if (reply is Failure && reply.replyLost)
            Failure("It is not certain that the key was saved. Enter it once more.")
        else reply.worded(call)
    }

    suspend fun choose(
        source: Connected,
        server: String,
        scope: McpScope,
        id: String,
        on: Boolean?,
    ): SessionResult<Unit> =
        change(source, setMcpSwitch(server, scope, id, on)) { list ->
            Unit.takeIf { list.choice(server, scope, id) == on }
        }

    suspend fun signOut(source: Connected, server: McpServer): SessionResult<Unit> =
        change(source, signOutOfMcp(server.id)) { list ->
            Unit.takeIf {
                list.servers.any { it.id == server.id && it.status == McpStatus.NEEDS_SIGN_IN }
            }
        }

    suspend fun scan(source: Connected) =
        actions.mcp(source, scanMcpImports(), scanTime).read("Could not read them. Try again.")

    suspend fun import(source: Connected, found: Set<String>) =
        actions
            .mcp(source, importMcpServers(found), scanTime)
            .read("The connection was lost. The list shows what was imported.")

    suspend fun repositoryFiles(source: Connected, project: String) =
        actions
            .mcp(source, mcpRepositoryFiles(project), scanTime)
            .read("Could not read the folder's files. Try again.")

    private fun <T> SessionResult<T>.read(lost: String): SessionResult<T> =
        when {
            this !is Failure -> this
            code == ErrorCodes.UNKNOWN_METHOD -> Failure(TOO_OLD_FOR_MCP, code)
            replyLost -> Failure(lost)
            else -> this
        }

    private fun SessionResult<*>.done(): SessionResult<Unit> =
        when (this) {
            is Failure -> this
            is Success -> Success(Unit)
        }

    private suspend fun <T : Any> change(
        source: Connected,
        call: SessionCall<T>,
        made: (EntityData.Mcp) -> T?,
    ): SessionResult<T> {
        val reply = actions.mcp(source, call)
        if (reply !is Failure || !reply.replyLost) return reply.worded(call)
        if (link.state.value === source)
            return inList(listTime, made)?.let(::Success)
                ?: Failure("The change was not made. Try again.")
        withTimeoutOrNull(reconnectTime) { link.state.first { it is Connected && it !== source } }
            ?: return Failure("The connection was lost. The list shows what holds when it is back.")
        return inList(listTime, made)?.let(::Success)
            ?: Failure("The connection was lost before the change was made. Try again.")
    }

    private suspend fun <T : Any> inList(wait: Duration, made: (EntityData.Mcp) -> T?): T? =
        withTimeoutOrNull(wait) {
            link.directory.snapshot.mapNotNull { it.mcp()?.let(made) }.first()
        }

    private fun <T> SessionResult<T>.worded(call: SessionCall<*>): SessionResult<T> {
        if (this !is Failure) return this
        val adds = call.method == McpMethods.add || call.method == McpMethods.update
        val words =
            when {
                code == ErrorCodes.UNKNOWN_METHOD -> TOO_OLD_FOR_MCP
                call.method == McpMethods.setSecret && code == ErrorCodes.INVALID_PARAMS ->
                    "The server does not take this key any more. Look at its settings."
                call.method == McpMethods.setSecret && code == ErrorCodes.INTERNAL ->
                    "The computer could not save the key. Try again."
                code == ErrorCodes.CONFLICT && adds ->
                    "Another server already has this name. Choose a different one."
                code == ErrorCodes.NOT_FOUND ->
                    "It is no longer there. The list shows what is left."
                code == ErrorCodes.LIMIT_REACHED && call.method == McpMethods.add ->
                    "The list is full with 50 servers. Remove one to add another."
                code == ErrorCodes.LIMIT_REACHED ->
                    "There are 1,000 choices already. Set one back to As usual first."
                else -> return this
            }
        return Failure(words, code)
    }
}
