package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.LEFT_OUT_EVENT
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SessionPort
import io.github.wilsonwan.whaleshark.protocol.TerminalChange
import io.github.wilsonwan.whaleshark.protocol.TerminalRecord
import io.github.wilsonwan.whaleshark.protocol.readTerminalChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.jsonPrimitive

internal data class ServerStopFailure(val port: Int, val message: String)

/** Activity and the empty browser share the visible session's list. */
internal class SessionServers(private val machine: MachineSessions, private val session: String) {
    private class Visit(val connection: Connected) {
        var viewers = 0
        var job: Job? = null
    }

    private var visit: Visit? = null
    private val lock = Mutex()
    private var revision = 0L

    var terminals by mutableStateOf<List<TerminalRecord>>(emptyList())
        private set

    var terminalFailure by mutableStateOf<String?>(null)
        private set

    var ports by mutableStateOf<List<SessionPort>?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var stopFailure by mutableStateOf<ServerStopFailure?>(null)
        private set

    var stopping by mutableStateOf<Int?>(null)
        private set

    var enabled by mutableStateOf(discovery())
        private set

    var canOpen by mutableStateOf(false)
        private set

    private fun discovery() = machine.serverSettings.current?.discoverSessionPorts != false

    fun canLook(connection: Connected) = machine.connection === connection && discovery()

    suspend fun lookup(connection: Connected) = lock.withLock {
        if (!canLook(connection)) return@withLock null
        machine.actions.ports(connection, session).takeIf { canLook(connection) }
    }

    private fun clear() {
        revision++
        ports = null
        failure = null
        stopFailure = null
        stopping = null
    }

    suspend fun follow(connection: Connected) {
        if (machine.connection !== connection || SESSION_SERVERS !in connection.features) return
        val active =
            visit?.takeIf { it.connection === connection }
                ?: Visit(connection).also { next ->
                    visit?.job?.cancel()
                    visit = next
                    terminals = emptyList()
                    terminalFailure = null
                    clear()
                    enabled = discovery()
                    next.job =
                        machine.scope.launch {
                            launch { watchTerminals(next) }
                            launch {
                                machine.link.directory.snapshot.collect {
                                    canOpen =
                                        PORT_STREAMS in connection.features &&
                                            machine.serverSettings.current
                                                ?.allowPortForwardStreams != false
                                }
                            }
                            machine.link.directory.snapshot
                                .map { discovery() }
                                .distinctUntilChanged()
                                .collectLatest { discover ->
                                    enabled = discover
                                    if (!discover) clear()
                                    else
                                        while (visit === next && canLook(connection)) {
                                            if (stopping == null) refresh(next)
                                            delay(portsLookEvery)
                                        }
                                }
                        }
                }
        active.viewers++
        try {
            awaitCancellation()
        } finally {
            active.viewers--
            if (active.viewers == 0 && visit === active) {
                visit = null
                active.job?.cancel()
                clear()
                terminals = emptyList()
                canOpen = false
            }
        }
    }

    private suspend fun refresh(active: Visit) {
        val before = revision
        val result = lookup(active.connection) ?: return
        if (active !== visit || before != revision) return
        when (result) {
            is Success -> {
                ports = result.value
                failure = null
            }
            is Failure -> {
                ports = null
                failure =
                    when (result.code) {
                        ErrorCodes.UNSUPPORTED,
                        ErrorCodes.UNKNOWN_METHOD -> "Finding local servers requires a Linux host."
                        else -> "Could not look up local servers. Try again."
                    }
            }
        }
    }

    fun retry() {
        val active = visit ?: return
        if (stopping == null && !lock.isLocked && canLook(active.connection))
            machine.scope.launch { refresh(active) }
    }

    fun stop(row: SessionPort) {
        val active = visit ?: return
        val token = row.stopToken ?: return
        if (
            row.source == null ||
                stopping != null ||
                row !in ports.orEmpty() ||
                !canLook(active.connection)
        )
            return
        val before = ++revision
        stopping = row.port
        stopFailure = null
        machine.scope.launch {
            val reply = machine.actions.stopPort(active.connection, session, token)
            if (active !== visit || before != revision || !canLook(active.connection)) return@launch
            if (reply is Failure) {
                val message =
                    if (reply.code == "changed") "The listener changed. Check the refreshed list."
                    else reply.message.marked()
                stopFailure = ServerStopFailure(row.port, message)
            }
            refresh(active)
            if (active === visit && before == revision) stopping = null
        }
    }

    private suspend fun watchTerminals(active: Visit) = coroutineScope {
        var listing: Job? = null
        val changes = mutableMapOf<String, TerminalRecord?>()
        fun load() {
            listing?.cancel()
            changes.clear()
            listing = launch {
                val reply = machine.actions.terminals.list(active.connection, session)
                if (visit !== active || machine.connection !== active.connection) return@launch
                when (reply) {
                    is Failure -> terminalFailure = "Could not list terminals."
                    is Success -> {
                        val found =
                            reply.value
                                .filter { it.session == session }
                                .associateByTo(linkedMapOf()) { it.id }
                        for ((id, record) in changes) {
                            if (record == null) found.remove(id) else found[id] = record
                        }
                        terminals = found.values.toList()
                        terminalFailure = null
                    }
                }
                changes.clear()
            }
        }

        fun apply(id: String, record: TerminalRecord?) {
            if (listing?.isActive == true) changes[id] = record
            terminals =
                when {
                    record == null -> terminals.filter { it.id != id }
                    terminals.any { it.id == id } ->
                        terminals.map { if (it.id == id) record else it }
                    else -> terminals + record
                }
        }

        launch(start = CoroutineStart.UNDISPATCHED) {
            machine.link.events.collect { event ->
                if (visit !== active || machine.connection !== active.connection) return@collect
                if (
                    event.name == LEFT_OUT_EVENT &&
                        event.data["name"]?.jsonPrimitive?.content?.startsWith("terminals.") == true
                )
                    load()
                when (val change = readTerminalChange(event)) {
                    is TerminalChange.Changed ->
                        if (change.terminal.session == session)
                            apply(change.terminal.id, change.terminal)
                    is TerminalChange.Removed -> apply(change.id, null)
                    null -> Unit
                }
            }
        }
        load()
    }
}
