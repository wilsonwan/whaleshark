package io.github.wilsonwan.whaleshark.protocol

import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The server holds at most 1 machine, 1 settings, 1,000 projects and 2,000 sessions. */
const val MAX_ENTITIES = 10_000

const val MAX_HELD_EVENTS = 10_000

/** [cursor] is null until a reply was applied. [entities] is read-only. */
data class DirectorySnapshot(val cursor: Cursor?, val entities: Map<EntityKey, Entity>)

/**
 * A copy of the server's directory, kept up to date from `directory.changed` events by their
 * cursor. Events that arrive while a subscribe is in flight are held, and judged once the reply is
 * applied. A gap or another epoch subscribes again, in [scope], from the cursor held.
 */
class DirectoryStore(private val scope: CoroutineScope) {
    private class Started(val generation: Long, val connection: ClientConnection)

    private val lock = Any()
    private var connection: ClientConnection? = null
    private var staleUpTo = 0L
    private val mutableSnapshot = MutableStateFlow(DirectorySnapshot(null, emptyMap()))
    private var inFlight = 0
    private var issued = 0L
    private var applied = 0L
    private val held = ArrayList<DirectoryChange>()
    private var heldOverflowed = false

    val snapshot: StateFlow<DirectorySnapshot> = mutableSnapshot.asStateFlow()

    val cursor: Cursor?
        get() = snapshot.value.cursor

    constructor(
        connection: ClientConnection,
        scope: CoroutineScope,
    ) : this(scope) {
        follow(connection)
    }

    /**
     * From now on changes are read from [connection] only, and [subscribe] calls it. The entities
     * and the cursor are kept. Events held for an earlier connection are dropped, and so is the
     * reply of a subscribe still waiting on it.
     */
    fun follow(connection: ClientConnection) {
        synchronized(lock) {
            this.connection = connection
            staleUpTo = issued
            inFlight = 0
            held.clear()
            heldOverflowed = false
        }
        connection.addEventListener { event ->
            if (event is KnownEvent.DirectoryChanged) receive(connection, event.change)
        }
    }

    /**
     * Calls `directory.subscribe` and applies its reply. Throws the call's [CallException], and an
     * [IllegalStateException] when no connection is followed.
     */
    suspend fun subscribe(cursor: Cursor? = this.cursor) {
        val started = synchronized(lock) { start() }
        run(started, cursor)
    }

    private fun start(): Started {
        val connection = checkNotNull(connection) { "No connection is followed" }
        inFlight++
        return Started(++issued, connection)
    }

    private suspend fun run(started: Started, cursor: Cursor?) {
        var result: DirectorySubscribeResult? = null
        try {
            result = started.connection.subscribeDirectory(cursor)
        } finally {
            synchronized(lock) { complete(started.generation, result) }?.invoke()
        }
    }

    private fun complete(generation: Long, result: DirectorySubscribeResult?): OutsideLock? {
        if (generation <= staleUpTo) return null
        inFlight--
        if (result != null && generation > applied) {
            applied = generation
            apply(Cursor(result.epoch, result.seq), result.entities, result.reset)?.let {
                return it
            }
        }
        return if (inFlight == 0) judgeHeld() else null
    }

    private fun receive(source: ClientConnection, change: DirectoryChange) {
        val effect =
            synchronized(lock) {
                when {
                    source !== connection -> null
                    inFlight > 0 -> {
                        hold(change)
                        null
                    }
                    else -> judge(change)
                }
            }
        effect?.invoke()
    }

    private fun hold(change: DirectoryChange) {
        when {
            heldOverflowed -> {}
            held.size < MAX_HELD_EVENTS -> held.add(change)
            else -> {
                held.clear()
                heldOverflowed = true
            }
        }
    }

    private fun judgeHeld(): OutsideLock? {
        val events = held.toList()
        held.clear()
        if (heldOverflowed) {
            heldOverflowed = false
            return resubscribe(cursor)
        }
        for (change in events) judge(change)?.let {
            return it
        }
        return null
    }

    private fun judge(change: DirectoryChange): OutsideLock? {
        val cursor = cursor ?: return null
        return when {
            change.epoch != cursor.epoch -> resubscribe(cursor)
            change.seq <= cursor.seq -> null
            change.previous == cursor.seq ->
                apply(Cursor(cursor.epoch, change.seq), change.entities, reset = false)
            else -> resubscribe(cursor)
        }
    }

    private fun resubscribe(cursor: Cursor?): OutsideLock {
        val started = start()
        return {
            scope.launch {
                try {
                    run(started, cursor)
                } catch (_: CallException) {}
            }
        }
    }

    private fun apply(cursor: Cursor, entities: List<Entity>, reset: Boolean): OutsideLock? {
        val next = if (reset) HashMap() else HashMap(snapshot.value.entities)
        for (entity in entities) next[entity.key] = entity
        if (next.size > MAX_ENTITIES) {
            val owner = checkNotNull(connection)
            return {
                owner.protocolError("the directory holds more than $MAX_ENTITIES entities")
            }
        }
        mutableSnapshot.value = DirectorySnapshot(cursor, Collections.unmodifiableMap(next))
        return null
    }
}
