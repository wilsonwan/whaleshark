package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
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
import kotlinx.coroutines.launch

/** The key that is asked for now, of the server with the id [server]. */
internal data class McpEntry(val server: String, val key: McpKey)

internal class McpBook(private val machine: MachineSessions, clock: TimeSource) {
    private val servers = McpServers(machine.link, machine.actions)
    val signIn = McpSignIn(machine.link, machine.actions, machine.scope, clock)

    private data class Problem(val place: String, val message: String)

    private val changing = mutableStateSetOf<String>()
    private var problem by mutableStateOf<Problem?>(null)

    var entering by mutableStateOf<McpEntry?>(null)

    /** What the form for a new server starts with, once, after a choice from a project's file. */
    var copied: McpDraft? = null

    /** [place] is the id of a server, or [FORM], [KEY] or [IMPORT]. */
    fun busy(place: String) = place in changing

    fun problem(place: String) = problem?.takeIf { it.place == place }?.message

    fun forget(place: String) {
        if (problem?.place == place) problem = null
    }

    private fun <T> change(
        place: String,
        done: (T) -> Unit = {},
        run: suspend (Connected) -> SessionResult<T>,
    ) {
        val source = machine.connection
        if (source == null) {
            problem = Problem(place, "Not connected to ${machine.name}.")
            return
        }
        if (!changing.add(place)) return
        problem = null
        machine.scope.launch {
            val result =
                try {
                    run(source)
                } finally {
                    changing.remove(place)
                }
            when (result) {
                is SessionResult.Failure -> problem = Problem(place, result.message)
                is SessionResult.Success -> done(result.value)
            }
        }
    }

    fun enable(server: McpServer, on: Boolean) =
        change(server.id) { servers.enable(it, server, on) }

    /** Offers what the server still needs, once it is saved. */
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

    private fun offer(server: McpServer) =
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
    fun import(found: McpSearch, done: () -> Unit) =
        change(
            IMPORT,
            { results ->
                found.refused = results.mapNotNull { it.error?.let { why -> it.id to why } }.toMap()
                found.chosen = emptySet()
                if (found.refused.isEmpty()) done()
                else found.copied += results.filter { it.server != null }.map { it.id }
            },
        ) {
            servers.import(it, found.chosen)
        }

    companion object {
        const val FORM = "form"
        const val KEY = "key"
        const val IMPORT = "import"
    }
}
