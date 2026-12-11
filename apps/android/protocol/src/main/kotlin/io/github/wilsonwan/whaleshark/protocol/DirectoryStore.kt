package io.github.wilsonwan.whaleshark.protocol

import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * The most entities the store holds. The server holds at most 1 machine, 1 settings, 1,000 projects
 * and 2,000 sessions; more than three times that can only be a broken server.
 */
const val MAX_ENTITIES = 10_000

/** The most `directory.changed` events held while a subscribe is in flight. */
const val MAX_HELD_EVENTS = 10_000

/** [cursor] is null until a reply was applied. [entities] is read-only. */
data class DirectorySnapshot(val cursor: Cursor?, val entities: Map<EntityKey, Entity>)

/**
 * A copy of the server's directory, kept up to date from `directory.changed` events by their
 * cursor. Events that arrive while a subscribe is in flight are held, and judged once the reply is
 * applied. A gap or another epoch subscribes again, in [scope], from the cursor held.
 */
class DirectoryStore(private val connection: ClientConnection, private val scope: CoroutineScope) {
    private val lock = Any()
    private val mutableSnapshot = MutableStateFlow(DirectorySnapshot(null, emptyMap()))
    private var subscribed = false
    private var inFlight = 0
    private var issued = 0L
    private var applied = 0L
    private val held = ArrayList<DirectoryChange>()
    private var heldOverflowed = false

    val snapshot: StateFlow<DirectorySnapshot> = mutableSnapshot.asStateFlow()

    val cursor: Cursor?
        get() = snapshot.value.cursor

    init {
        connection.addEventListener { event ->
            if (event is KnownEvent.DirectoryChanged) receive(event.change)
        }
    }

    /** Calls `directory.subscribe` and applies its reply. Throws the call's [CallException]. */
    suspend fun subscribe(cursor: Cursor? = this.cursor) {
        val generation = synchronized(lock) { start() }
        run(generation, cursor)
    }

    private fun start(): Long {
        subscribed = true
        inFlight++
        return ++issued
    }

    private suspend fun run(generation: Long, cursor: Cursor?) {
        var result: DirectorySubscribeResult? = null
        try {
            result = connection.subscribeDirectory(cursor)
        } finally {
            synchronized(lock) { complete(generation, result) }?.invoke()
        }
    }

    private fun complete(generation: Long, result: DirectorySubscribeResult?): OutsideLock? {
        inFlight--
        if (result != null && generation > applied) {
            applied = generation
            apply(Cursor(result.epoch, result.seq), result.entities, result.reset)?.let {
                return it
            }
        }
        return if (inFlight == 0) judgeHeld() else null
    }

    private fun receive(change: DirectoryChange) {
        val effect =
            synchronized(lock) {
                when {
                    !subscribed -> null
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
        val generation = start()
        return {
            scope.launch {
                try {
                    run(generation, cursor)
                } catch (_: CallException) {}
            }
        }
    }

    private fun apply(cursor: Cursor, entities: List<Entity>, reset: Boolean): OutsideLock? {
        val next = if (reset) HashMap() else HashMap(snapshot.value.entities)
        for (entity in entities) next[entity.key] = entity
        if (next.size > MAX_ENTITIES) {
            return {
                connection.protocolError("the directory holds more than $MAX_ENTITIES entities")
            }
        }
        mutableSnapshot.value = DirectorySnapshot(cursor, Collections.unmodifiableMap(next))
        return null
    }
}
