package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.McpImported
import io.github.wilsonwan.whaleshark.protocol.McpKey
import io.github.wilsonwan.whaleshark.protocol.McpScope
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.mcp.McpAccess
import io.github.wilsonwan.whaleshark.sessions.mcp.McpDraft
import io.github.wilsonwan.whaleshark.sessions.mcp.McpNeed
import io.github.wilsonwan.whaleshark.sessions.mcp.McpServers
import io.github.wilsonwan.whaleshark.sessions.mcp.McpSignIn
import io.github.wilsonwan.whaleshark.sessions.mcp.draft
import io.github.wilsonwan.whaleshark.sessions.mcp.mcp
import io.github.wilsonwan.whaleshark.sessions.mcp.need
import kotlin.time.TimeSource

/** The key that is asked for now, of the server with the id [server]. */
internal data class McpEntry(val server: String, val key: McpKey)

internal class McpBook(val machine: MachineSessions, clock: TimeSource) {
    private val servers = McpServers(machine.link, machine.actions)
    val signIn = McpSignIn(machine.link, machine.actions, machine.scope, clock)

    private val changes = Changes(machine.scope)

    var entering by mutableStateOf<McpEntry?>(null)

    /** What the form for a new server starts with, once, after a choice from a project's file. */
    var copied: McpDraft? = null

    /** [place] is the id of a server, or [FORM], [KEY] or [IMPORT]. */
    fun busy(place: String) = changes.busy(place)

    fun problem(place: String) = changes.problem(place)

    fun forget(place: String) = changes.forget(place)

    private fun <T> change(
        place: String,
        done: (T) -> Unit = {},
        run: suspend (Connected) -> SessionResult<T>,
    ) {
        val source =
            machine.connection ?: return changes.fail(place, "Not connected to ${machine.name}.")
        changes.run(place, done) { run(source) }
    }

    fun enable(server: McpServer, on: Boolean) =
        change(server.id) { servers.enable(it, server, on) }

    fun save(draft: McpDraft, old: McpServer?, done: () -> Unit) =
        change(
            FORM,
            { saved: McpServer ->
                done()
                offer(saved)
            },
        ) {
            if (old == null) servers.add(it, draft.definition())
            else servers.replace(it, old, draft.definition())
        }

    /** Asks for what a server that was just saved still needs. */
    fun offer(server: McpServer) =
        when (val need = server.need) {
            is McpNeed.Key -> entering = McpEntry(server.id, need.key)
            McpNeed.SignIn -> signIn.start(server, asked = false)
            null -> {}
        }

    fun solve(server: McpServer) =
        when (val need = server.need) {
            is McpNeed.Key -> entering = McpEntry(server.id, need.key)
            McpNeed.SignIn -> signIn.start(server)
            null -> {}
        }

    fun enter(server: McpServer, access: McpAccess) {
        signIn.cancel()
        change(server.id, ::offer) {
            servers.replace(it, server, server.draft().entering(access).definition())
        }
    }

    /** Goes on with the next key that is missing. A null [value] deletes the key. */
    fun setKey(server: McpServer, key: McpKey, value: String?) =
        change(
            KEY,
            { _: Unit ->
                entering = null
                if (value != null)
                    machine.link.directory.snapshot.value
                        .mcp()
                        ?.servers
                        ?.find { it.id == server.id }
                        ?.need
                        ?.let { it as? McpNeed.Key }
                        ?.takeIf { it.key != key }
                        ?.let { entering = McpEntry(server.id, it.key) }
            },
        ) {
            servers.setKey(it, server, key, value)
        }

    fun choose(server: McpServer, scope: McpScope, id: String, on: Boolean?) =
        change(server.id) { servers.choose(it, server.id, scope, id, on) }

    fun signOut(server: McpServer) = change(server.id) { servers.signOut(it, server) }

    fun remove(server: McpServer) = change(server.id) { servers.remove(it, server) }

    fun scan(found: McpSearch) =
        change(IMPORT, { value -> found.agents = value }) { servers.scan(it) }

    fun files(found: McpSearch, project: String) =
        change(IMPORT, { value -> found.files = project to value }) {
            servers.repositoryFiles(it, project)
        }

    /** Calls [done] when all of them were copied. */
    fun import(
        found: McpSearch,
        share: suspend (McpServer) -> Boolean,
        done: () -> Unit,
    ) =
        change<List<McpImported>>(
            IMPORT,
            { results ->
                found.refused = results.mapNotNull { it.error?.let { why -> it.id to why } }.toMap()
                found.chosen = emptySet()
                if (found.refused.isEmpty()) done()
                else found.copied += results.filter { it.server != null }.map { it.id }
            },
        ) {
            when (val result = servers.import(it, found.chosen)) {
                is SessionResult.Failure -> result
                is SessionResult.Success ->
                    SessionResult.Success(
                        result.value.map { row ->
                            val server = row.server
                            if (server == null || share(server)) row
                            else row.copy(error = "not_shared")
                        }
                    )
            }
        }

    companion object {
        const val FORM = "form"
        const val KEY = "key"
        const val IMPORT = "import"
    }
}
