package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private val HIDDEN_LIMIT = 30.seconds

/**
 * The connections of the saved entries, held while the app is visible. Every member returns at once
 * and may be called from any thread. Cancelling the scope closes everything.
 */
class MachineConnections
internal constructor(
    private val scope: CoroutineScope,
    private val make: (entry: MachineEntry, scope: CoroutineScope) -> MachineConnection,
    private val hubWays: HubWays = HubWays(),
    private val elapsed: (() -> Long)? = null,
) {
    constructor(
        scope: CoroutineScope,
        parts: ConnectionParts,
        elapsed: (() -> Long)? = null,
    ) : this(
        scope,
        { entry, own -> MachineConnection(entry, parts, own) },
        parts.hubWays,
        elapsed,
    ) {
        parts.hubWays.open = { hub, computer ->
            (get(hub) ?: throw NotConnectedException()).openComputer(computer)
        }
    }

    init {
        hubWays.onChange = ::settleHub
    }

    private class Held(val connection: MachineConnection, val job: Job) {
        var watching = false
        var kept = 0
        /** Another one that is held reaches its computer through this one. */
        var leads = false
        var closed = false
        var closes = 0L

        val held
            get() = watching || kept > 0

        fun closeIfReleased() {
            if (!held && !leads && !closed) {
                closed = true
                closes++
                connection.close()
            }
        }
    }

    private var deadline = 0L

    @Synchronized fun hiddenCloses(id: String) = held[id]?.closes ?: 0L

    @Synchronized
    fun watch(connections: Set<MachineConnection>) {
        val expired = hiddenTooLong()
        for (link in held.values) {
            val previously = link.watching
            link.watching = link.connection in connections
            if (expired && (previously || closing != null)) link.closeIfReleased()
        }
        settleHub()
    }

    /**
     * Holds the connection to the hub, open also while the app is hidden, for as long as needed.
     */
    @Synchronized
    private fun settleHub() {
        for ((id, link) in held) {
            val leads =
                id == hubWays.hub &&
                    held.any { (other, one) ->
                        one.held && !one.closed && other != id && hubWays.isNeededBy(other)
                    }
            if (leads == link.leads) continue
            link.leads = leads
            if (leads) {
                link.closed = false
                link.connection.start()
            } else if (hiddenTooLong()) link.closeIfReleased()
        }
    }

    /**
     * Keeps [connection] open while the app is hidden, also past the limit, until the returned
     * function is called.
     */
    @Synchronized
    fun keep(connection: MachineConnection): () -> Unit {
        val link = held.values.find { it.connection === connection } ?: return {}
        link.kept++
        settleHub()
        var released = false
        return {
            synchronized(this) {
                if (!released) {
                    released = true
                    link.kept--
                    if (hiddenTooLong()) link.closeIfReleased()
                    settleHub()
                }
            }
        }
    }

    /** Starts [connection] also while the app is hidden. Then only [watch] or [keep] holds it. */
    @Synchronized
    fun start(connection: MachineConnection) {
        held.values.find { it.connection === connection }?.closed = false
        connection.start()
    }

    private fun hiddenTooLong() = !visible && (elapsed?.invoke() ?: 0L) >= deadline

    private val held = HashMap<String, Held>()
    private var visible = false
    private var closing: Job? = null

    /**
     * The saved entries, each with its own id. One that is gone or that changed is closed for good,
     * and a changed one gets a new connection. While the app is visible a new connection starts in
     * the background.
     */
    @Synchronized
    fun update(entries: List<MachineEntry>) {
        val wanted = entries.associateBy { it.id }
        require(wanted.size == entries.size) { "Two entries have the same id" }
        val gone = held.filter { (id, old) -> wanted[id] != old.connection.entry }
        for ((id, old) in gone) {
            held.remove(id)
            old.job.cancel()
        }
        for ((id, entry) in wanted) {
            if (id in held) continue
            val job = SupervisorJob(scope.coroutineContext[Job])
            val connection = make(entry, CoroutineScope(scope.coroutineContext + job))
            connection.visible(visible)
            held[id] = Held(connection, job)
            if (visible) connection.start()
        }
    }

    @Synchronized fun get(id: String): MachineConnection? = held[id]?.connection

    /** Starts every idle connection in the background and checks every connected one. */
    @Synchronized
    fun appVisible() {
        visible = true
        closing?.cancel()
        closing = null
        held.values.forEach { it.closed = false }
        each {
            it.visible(true)
            it.start()
            it.foreground()
        }
    }

    /** Closes every unwatched connection unless the app is visible again within 30 seconds. */
    @Synchronized
    fun appHidden() {
        if (!visible) return
        visible = false
        deadline = (elapsed?.invoke() ?: 0L) + HIDDEN_LIMIT.inWholeMilliseconds
        each { it.visible(false) }
        closing = scope.launch {
            delay(HIDDEN_LIMIT)
            synchronized(this@MachineConnections) {
                ensureActive()
                deadline = 0L
                held.values.forEach { it.closeIfReleased() }
            }
        }
    }

    @Synchronized fun networkChanged() = each { it.networkChanged() }

    private fun each(act: (MachineConnection) -> Unit) = held.values.forEach { act(it.connection) }
}
