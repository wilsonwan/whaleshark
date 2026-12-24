package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.PortStream
import java.io.IOException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update

/** The hub that may lead this phone to computers that it does not reach itself. */
data class HubRoute(
    /** The connection to the hub. */
    val hub: String,
    /** The ids of the servers that the hub leads to now. */
    val computers: Set<String>,
    /** The ids of those that it never leads to, with its own. */
    val never: Set<String>,
)

/** The ways through the hub to computers. Every member may be called from any thread. */
class HubWays {
    private data class Known(val way: HubRoute?, val servers: Map<String, String>)

    private val known = MutableStateFlow(Known(null, emptyMap()))
    private val needing = MutableStateFlow(emptySet<String>())
    @Volatile internal var onChange: () -> Unit = {}
    @Volatile
    internal var open: suspend (hub: String, computer: String) -> PortStream = { _, _ ->
        throw IOException("There is no connection to the hub")
    }

    internal val hub
        get() = known.value.way?.hub

    /**
     * Takes [way] from now on, or none for null. [servers] has the id of the server that each
     * connection leads to. Streams that are open stay.
     */
    fun use(way: HubRoute?, servers: Map<String, String>) {
        val next = Known(way, servers)
        if (known.value == next) return
        known.value = next
        onChange()
    }

    /** Whether the server [computer] can be reached through the hub now. */
    fun leadsTo(computer: String) = known.value.way.leadsTo(computer)

    /**
     * Runs SSH to the server [computer] inside a stream of the hub, whatever address it is given.
     */
    fun client(computer: String): SshClient = SshlibClient { open(computer) }

    private suspend fun open(computer: String): SshSocket {
        val hub =
            hub?.takeIf { leadsTo(computer) } ?: throw SocketNotOpened(UnreachableKind.Unreachable)
        val stream =
            try {
                open(hub, computer)
            } catch (_: IOException) {
                throw SocketNotOpened(UnreachableKind.Unreachable)
            } catch (_: NotConnectedException) {
                throw SocketNotOpened(UnreachableKind.Unreachable)
            }
        return StreamSocket(stream)
    }

    /** Whether [connection] waits for the hub, or goes through it. */
    internal fun isNeededBy(connection: String) = connection in needing.value

    internal fun to(connection: String) = HubLead(connection)

    private fun HubRoute?.leadsTo(computer: String?) =
        this != null && computer in computers && computer !in never

    /** The way through the hub for one connection. */
    internal inner class HubLead(private val connection: String) {
        private fun Known.leads() = way.leadsTo(servers[connection])

        val leads
            get() = known.value.leads()

        /** Whether the hub may lead there once it is connected. */
        val mayLead: Boolean
            get() {
                val (way, servers) = known.value
                val computer = servers[connection]
                return way != null && computer != null && computer !in way.never
            }

        val client
            get() = client(known.value.servers[connection].orEmpty())

        suspend fun awaitLead() {
            known.first { it.leads() }
        }

        suspend fun awaitNoLead() {
            known.first { !it.leads() }
        }

        fun need(needed: Boolean) {
            if (isNeededBy(connection) == needed) return
            needing.update { if (needed) it + connection else it - connection }
            onChange()
        }
    }
}
