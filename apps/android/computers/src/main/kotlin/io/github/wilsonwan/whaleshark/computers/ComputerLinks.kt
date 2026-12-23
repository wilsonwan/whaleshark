package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessRequest
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** An open connection to a computer whose server knows of other computers. */
interface ComputerLink {
    /** The app's own id of the connection. */
    val connection: String

    /**
     * What the server says about its computer. Null until it told that, and while the app does not
     * hold this connection under the id that the server gives.
     */
    val computer: ListedComputer?

    /** What other devices ask for there. */
    val requests: List<AccessRequest>

    /** The result, or null when the server refused or the connection ended. */
    suspend fun <T : Any> request(call: SessionCall<T>): T?
}

/** The open connections that this app can use to ask and to answer. */
interface ComputerLinks {
    fun all(): List<ComputerLink>

    /** Whether a computer is connected whose server is too old to carry a request. */
    fun hasOld(): Boolean

    /** Calls [listener] after each change until the returned function is called. */
    fun onChange(listener: () -> Unit): () -> Unit

    /** Hears what happens to the requests that this app made. */
    fun onAsked(listener: (ComputerLink, Access.Heard) -> Unit): () -> Unit
}

internal class Listeners<T> {
    private val all = linkedSetOf<T>()

    fun add(listener: T): () -> Unit {
        all += listener
        return { all -= listener }
    }

    fun each(call: (T) -> Unit) = all.toList().forEach(call)
}

/** Follows the connections of the app. Use it on one thread, which [scope] runs on too. */
internal class FollowedLinks(private val scope: CoroutineScope) : ComputerLinks {
    private val followed = linkedMapOf<String, Followed>()
    private var ids = emptyMap<String, String>()
    private val changes = Listeners<() -> Unit>()
    private val asked = Listeners<(ComputerLink, Access.Heard) -> Unit>()

    override fun all(): List<ComputerLink> = followed.values.mapNotNull { it.link }

    override fun hasOld() = followed.values.any { it.old }

    override fun onChange(listener: () -> Unit) = changes.add(listener)

    override fun onAsked(listener: (ComputerLink, Access.Heard) -> Unit) = asked.add(listener)

    private fun changed() = changes.each { it() }

    /** [servers] has each connection, and [held] the id that the app holds it under. */
    fun update(servers: Map<String, MachineLink>, held: Map<String, String>) {
        val gone = followed.filter { (id, one) -> servers[id] !== one.server }
        for ((id, one) in gone) {
            one.close()
            followed -= id
        }
        val before = ids
        ids = held
        for ((id, server) in servers) if (id !in followed) {
            val one = Followed(id, server)
            followed[id] = one
            one.start()
        }
        if (gone.isNotEmpty() || before != held) changed()
    }

    private inner class Followed(private val id: String, val server: MachineLink) {
        private var connected: MachineState.Connected? = null
        var link: Open? = null
        var old = false
        private var jobs = emptyList<Job>()

        fun start() {
            jobs =
                listOf(
                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                        server.events.collect(::receive)
                    },
                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                        server.state.collect(::follow)
                    },
                )
        }

        fun close() {
            jobs.forEach { it.cancel() }
            link = null
            old = false
        }

        private fun follow(state: MachineState) {
            val next = state as? MachineState.Connected
            if (next === connected) return
            connected = next
            old = next != null && Computers.FEATURE !in next.features
            val open = if (next == null || old) null else Open(next)
            link = open
            if (open != null) subscribe(open)
            changed()
        }

        private fun subscribe(to: Open) {
            val saidBefore = to.timesSaid
            val askedBefore = to.timesAsked
            scope.launch {
                val description = to.request(Computers.subscribe()) ?: return@launch
                if (link !== to || to.timesSaid != saidBefore) return@launch
                to.said = description.computer
                changed()
            }
            scope.launch {
                val requests = to.request(Access.subscribe()) ?: return@launch
                if (link !== to || to.timesAsked != askedBefore) return@launch
                to.requests = requests
                changed()
            }
        }

        private fun receive(event: Event) {
            val to = link ?: return
            when (event.name) {
                Computers.CHANGED -> {
                    val description = Computers.changed(event) ?: return subscribe(to)
                    to.timesSaid++
                    to.said = description.computer
                    changed()
                }
                Access.CHANGED -> {
                    val requests = Access.changed(event) ?: return subscribe(to)
                    to.timesAsked++
                    to.requests = requests
                    changed()
                }
                Access.OFFERED,
                Access.ENDED -> {
                    val heard = Access.heard(event) ?: return
                    asked.each { it(to, heard) }
                }
            }
        }

        inner class Open(private val on: MachineState.Connected) : ComputerLink {
            override val connection = id
            var said: ListedComputer? = null
            var timesSaid = 0
            var timesAsked = 0
            override var requests = emptyList<AccessRequest>()

            override val computer
                get() = said?.takeIf { link === this && it.id == ids[id] }

            override suspend fun <T : Any> request(call: SessionCall<T>): T? =
                try {
                    call.method.result(server.callOn(on, call.method.name, call.params))
                } catch (_: NotConnectedException) {
                    null
                } catch (_: ConnectionEndedException) {
                    null
                } catch (_: CallException) {
                    null
                }
        }
    }
}
