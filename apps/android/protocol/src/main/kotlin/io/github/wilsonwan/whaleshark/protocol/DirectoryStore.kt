package io.github.wilsonwan.whaleshark.protocol

import java.util.Collections
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * The server holds at most 1 machine, 1 settings, 1,000 projects, 2,000 sessions and 2,000 threads.
 */
const val MAX_ENTITIES = 10_000

const val MAX_ARCHIVED_SESSIONS = 500

const val MAX_HELD_EVENTS = 10_000

/**
 * [cursor] is null until a reply was applied. [entities] is read-only. [removedProjects] holds the
 * names of projects removed at or since the last reset, by id.
 */
data class DirectorySnapshot(
    val cursor: Cursor?,
    val entities: Map<EntityKey, Entity>,
    val unreadSince: Map<String, Long> = emptyMap(),
    val reset: Long = 0,
    val archiveRevision: Long = 0,
    val removedProjects: Map<String, String> = emptyMap(),
    val deletionRevision: Long = 0,
) {
    /** The id of the server, once it told one. */
    val server
        get() = serverIn(entities.values)

    fun session(id: String) = entities[EntityKey("session", id)]

    fun schedule(id: String) = entities[EntityKey("schedule", id)]?.data as? EntityData.Schedule

    fun mission(id: String) = entities[EntityKey("mission", id)]?.data as? EntityData.Mission

    fun missionThread(id: String) =
        entities[EntityKey("mission-thread", id)]?.data as? EntityData.MissionThread
}

/** [revision] changes even when a busy or unknown interval ends before the next collection. */
data class DirectoryActivity(
    val current: Boolean,
    val busy: Boolean,
    val revision: Long,
    val subscription: Long,
    val pending: Boolean,
)

private fun serverIn(entities: Collection<Entity>) = entities.firstNotNullOfOrNull {
    (it.data as? EntityData.Machine)?.serverId
}

private fun Entity.busy() = (data as? EntityData.Session)?.losesWorkOnRestart == true

private fun Entity.coversWork(sequence: Long) = seq > sequence || seq == sequence && busy()

private fun Entity.inRemoved(projects: Map<String, String>) =
    (data as? EntityData.Session)?.project in projects

/** Another server answered than the one that was expected. */
class OtherServerException : Exception()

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

    private var busy = false
    private var hasBaseline = false
    private var current = false
    private var revision = 0L
    private var missing: Cursor? = null
    private var observed: Cursor? = null
    private val work = HashMap<EntityKey, Long>()
    private val mutableActivity = MutableStateFlow(DirectoryActivity(false, false, 0, 0, false))
    val activity = mutableActivity.asStateFlow()

    private fun invalidate() {
        current = false
        revision++
    }

    private fun observe(next: Cursor, entities: List<Entity>): OutsideLock? {
        val previous = observed
        if (previous?.epoch != next.epoch) work.clear()
        if (previous?.epoch != next.epoch || previous.seq < next.seq) observed = next
        val removed = mutableSnapshot.value.removedProjects
        for (entity in entities) {
            if (!entity.busy() || entity.inRemoved(removed)) continue
            if (work.size == MAX_ENTITIES && entity.key !in work) return tooManyEntities()
            work[entity.key] = maxOf(work[entity.key] ?: entity.seq, entity.seq)
        }
        return null
    }

    private fun reconciled(): Boolean {
        val snapshot = mutableSnapshot.value
        if (snapshot.cursor != observed) return false
        for ((key, seq) in work) {
            val entity = snapshot.entities[key] ?: return false
            if (!entity.coversWork(seq)) return false
        }
        work.clear()
        return true
    }

    private fun publish() {
        if (current && inFlight == 0 && !reconciled()) invalidate()
        mutableActivity.value = DirectoryActivity(current, busy, revision, issued, inFlight > 0)
    }

    val snapshot: StateFlow<DirectorySnapshot> = mutableSnapshot.asStateFlow()

    val cursor: Cursor?
        get() = snapshot.value.cursor

    private val sessionWatches = mutableSetOf<(DirectoryChange) -> Unit>()

    /** Returns the first session revision seen directly after [from] during [call], if any. */
    suspend fun <T> withSessionChange(
        id: String,
        from: Cursor,
        call: suspend () -> T,
    ): Pair<T, Cursor?> {
        val key = EntityKey("session", id)
        var next: Cursor? = null
        val watch: (DirectoryChange) -> Unit = { change ->
            if (
                next == null &&
                    change.epoch == from.epoch &&
                    snapshot.value.session(id)?.seq == from.seq
            ) {
                val entity = change.entities.firstOrNull { it.key == key }
                if (entity != null) next = Cursor(change.epoch, entity.seq)
            }
        }
        synchronized(lock) { sessionWatches.add(watch) }
        val result =
            try {
                call()
            } finally {
                synchronized(lock) { sessionWatches.remove(watch) }
            }
        return result to next
    }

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
            missing = null
            invalidate()
            publish()
        }
        connection.addEventListener { event ->
            when {
                event is KnownEvent.DirectoryChanged -> receive(connection, event.change)
                event is KnownEvent.LeftOut && event.name == "directory.changed" ->
                    synchronized(lock) {
                            if (this.connection === connection) resubscribe(null) else null
                        }
                        ?.invoke()
            }
        }
    }

    /**
     * Calls `directory.subscribe` and applies its reply. Throws the call's [CallException], and an
     * [IllegalStateException] when no connection is followed. With the id of the [expected] server,
     * nothing of another one is applied, and this throws an [OtherServerException].
     */
    suspend fun subscribe(cursor: Cursor? = this.cursor, expected: String? = null) {
        val started = synchronized(lock) { start() }
        run(started, cursor, expected)
    }

    private fun isFrom(
        server: String,
        result: DirectorySubscribeResult,
        requested: Cursor?,
    ): Boolean =
        if (result.reset) serverIn(result.entities) == server
        else result.epoch == requested?.epoch && snapshot.value.server == server

    /**
     * Waits for pending subscriptions, then subscribes without a cursor on the same connection. A
     * non-null result identifies the full reply while [DirectoryActivity.subscription] matches.
     */
    suspend fun refresh(): Long? {
        val source = synchronized(lock) { connection } ?: return null
        while (true) {
            activity.first { !it.pending }
            val started =
                synchronized(lock) {
                    if (connection !== source) return null
                    if (inFlight == 0) start() else null
                } ?: continue
            val reset =
                try {
                    run(started, null)
                } catch (cancelled: CancellationException) {
                    synchronized(lock) {
                            if (
                                connection === source &&
                                    source.state.value is ConnectionState.Open &&
                                    issued == started.generation
                            )
                                resubscribe(null)
                            else null
                        }
                        ?.invoke()
                    throw cancelled
                }
            val reading = activity.value
            return started.generation.takeIf {
                reset && reading.current && !reading.pending && it == reading.subscription
            }
        }
    }

    private fun start(): Started {
        val connection = checkNotNull(connection) { "No connection is followed" }
        inFlight++
        return Started(++issued, connection).also { publish() }
    }

    private suspend fun resolveWork(
        started: Started,
        reset: DirectorySubscribeResult,
        deleted: MutableSet<EntityKey>,
    ): DirectorySubscribeResult {
        if (!reset.reset) return reset
        val absent =
            synchronized(lock) {
                val old = snapshot.value
                if (started.generation <= staleUpTo || old.cursor?.epoch != reset.epoch)
                    return reset
                val keys = mutableSetOf<EntityKey>()
                for (row in old.entities.values) if (row.seq < reset.seq && row.busy())
                    keys.add(row.key)
                if (observed?.epoch == reset.epoch)
                    for ((key, seq) in work) if (seq < reset.seq) keys.add(key)
                keys
            }
        if (absent.isEmpty()) return reset
        for (row in reset.entities) absent.remove(row.key)
        val archived = mutableListOf<Entity>()
        for (batch in absent.chunked(ProtocolLimits.MAX_GET_SESSIONS)) {
            val request = getSessions(batch.map { it.id })
            val reply =
                try {
                    val result = started.connection.call(request.method.name, request.params)
                    request.method.result(result)
                } catch (_: CallException) {
                    break
                } catch (_: JsonReadException) {
                    break
                }
            if (reply.epoch != reset.epoch) break
            for (key in batch) {
                val rows = reply.sessions.filter { it.key == key }
                if (rows.isEmpty() && key.id in reply.missing) deleted.add(key)
                val row = rows.singleOrNull() ?: continue
                if (
                    key.id !in reply.missing &&
                        row.seq <= reset.seq &&
                        (row.data as? EntityData.Session)?.archivedAt != null
                )
                    archived.add(row)
            }
        }
        return if (archived.isEmpty()) reset else reset.copy(entities = reset.entities + archived)
    }

    private suspend fun run(
        started: Started,
        cursor: Cursor?,
        expected: String? = null,
    ): Boolean {
        val deleted = mutableSetOf<EntityKey>()
        var result: DirectorySubscribeResult? = null
        try {
            val told = started.connection.subscribeDirectory(cursor)
            if (expected != null && !isFrom(expected, told, cursor)) throw OtherServerException()
            result = resolveWork(started, told, deleted)
        } finally {
            synchronized(lock) {
                    complete(started.generation, result, cursor, deleted).also { publish() }
                }
                ?.invoke()
        }
        return result.reset
    }

    private fun complete(
        generation: Long,
        result: DirectorySubscribeResult?,
        requested: Cursor?,
        deleted: Set<EntityKey>,
    ): OutsideLock? {
        if (generation <= staleUpTo) return null
        inFlight--
        val before = cursor
        val next = result?.let { Cursor(it.epoch, it.seq) }
        val gap = missing
        if (next != null && next.epoch == observed?.epoch)
            observe(next, result.entities)?.let {
                return it
            }
        when {
            generation < applied -> revision++
            result == null || next == null -> invalidate()
            !result.reset && before != null && requested?.epoch != next.epoch -> invalidate()
            before != null && before.epoch == next.epoch && next.seq < before.seq -> invalidate()
            !heldOverflowed && gap != null && gap.epoch == next.epoch && next.seq < gap.seq ->
                invalidate()
            gap != null && before?.epoch == next.epoch && gap.epoch != next.epoch -> invalidate()
            else -> {
                if (next.epoch != observed?.epoch && held.isEmpty() && !heldOverflowed)
                    observe(next, result.entities)?.let {
                        return it
                    }
                applied = generation
                if (before != next && held.none { it.epoch == next.epoch && it.seq == next.seq })
                    revision++
                if (!heldOverflowed) missing = null
                if (result.reset) hasBaseline = true
                current = hasBaseline
                apply(next, result.entities, result.reset, deleted = deleted)?.let {
                    return it
                }
            }
        }
        return if (inFlight == 0) judgeHeld() else null
    }

    private fun receive(source: ClientConnection, change: DirectoryChange) {
        val effect =
            synchronized(lock) {
                if (source !== connection || (cursor == null && inFlight == 0)) return
                val error = observe(Cursor(change.epoch, change.seq), change.entities)
                when {
                    error != null -> error
                    inFlight > 0 -> {
                        hold(change)
                        null
                    }
                    else -> judge(change)
                }.also { publish() }
            }
        effect?.invoke()
    }

    private fun hold(change: DirectoryChange) {
        val previous = held.lastOrNull()?.let { Cursor(it.epoch, it.seq) } ?: cursor
        if (
            change.entities.any { it.busy() } || previous != Cursor(change.epoch, change.previous)
        ) {
            invalidate()
        }
        when {
            heldOverflowed -> missing = Cursor(change.epoch, change.seq)
            held.size < MAX_HELD_EVENTS -> held.add(change)
            else -> {
                held.clear()
                heldOverflowed = true
                missing = Cursor(change.epoch, change.seq)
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
            if (missing != null) {
                val last = events.last()
                missing = Cursor(last.epoch, last.seq)
            }
            return it
        }
        return null
    }

    private fun judge(change: DirectoryChange): OutsideLock? {
        val cursor = cursor ?: return null
        return when {
            change.epoch == cursor.epoch && change.seq <= cursor.seq -> null
            change.epoch == cursor.epoch && change.previous == cursor.seq -> {
                for (watch in sessionWatches) watch(change)
                apply(Cursor(cursor.epoch, change.seq), change.entities, reset = false)
            }
            else -> {
                missing = Cursor(change.epoch, change.seq)
                resubscribe(cursor)
            }
        }
    }

    private fun resubscribe(cursor: Cursor?): OutsideLock {
        invalidate()
        val started = start()
        return {
            scope.launch {
                try {
                    run(started, cursor)
                } catch (e: CallException) {
                    if (e.failure is CallFailure.Unreadable) askAgain(started.connection)
                }
            }
        }
    }

    private suspend fun askAgain(source: ClientConnection) {
        var pause = FIRST_RETRY_MS
        while (true) {
            delay(pause)
            pause = minOf(pause * 2, LAST_RETRY_MS)
            val started =
                synchronized(lock) {
                    if (connection !== source) return
                    invalidate()
                    start()
                }
            try {
                run(started, null)
                return
            } catch (e: CallException) {
                if (e.failure !is CallFailure.Unreadable) return
            }
        }
    }

    private fun tooManyEntities(): OutsideLock {
        invalidate()
        val owner = checkNotNull(connection)
        return { owner.protocolError("the directory holds more than $MAX_ENTITIES entities") }
    }

    private var priority = emptyMap<String, Int>()
    private var releasedThrough = 0L

    /** Most important first, starting with the selected session. */
    fun retainArchives(ids: List<String>) {
        synchronized(lock) {
            priority =
                ids.asSequence().distinct().take(MAX_ARCHIVED_SESSIONS).withIndex().associate {
                    it.value to it.index
                }
        }
    }

    /**
     * Merge without moving the cursor. Returns false after a reset or if an evicted row may be
     * newer.
     */
    fun mergeSessions(epoch: String, reset: Long, sessions: List<Entity>): Boolean =
        synchronized(lock) {
            val snapshot = snapshot.value
            val cursor = snapshot.cursor ?: return false
            if (snapshot.reset != reset || cursor.epoch != epoch) return false
            require(
                sessions.size <= ProtocolLimits.MAX_GET_SESSIONS &&
                    sessions.all { it.data is EntityData.Session }
            )
            if (sessions.any { it.seq < releasedThrough && snapshot.session(it.id) == null })
                return false
            apply(cursor, sessions, reset = false, read = true) == null
        }

    private fun apply(
        cursor: Cursor,
        entities: List<Entity>,
        reset: Boolean,
        read: Boolean = false,
        deleted: Set<EntityKey> = emptySet(),
    ): OutsideLock? {
        val old = snapshot.value
        val next = if (reset) HashMap() else HashMap(old.entities)
        val unreadSince = if (reset) HashMap() else HashMap(old.unreadSince)
        val removedProjects = if (reset) HashMap() else HashMap(old.removedProjects)
        var archiveRevision = old.archiveRevision
        var deletionRevision = old.deletionRevision
        var released = if (reset) 0L else releasedThrough
        val archived =
            next.values
                .filter { (it.data as? EntityData.Session)?.archivedAt != null }
                .associateByTo(mutableMapOf()) { it.id }
        fun release() {
            val victim =
                archived.values.maxWith(
                    compareBy<Entity> { priority[it.id] ?: Int.MAX_VALUE }
                        .thenByDescending { (it.data as EntityData.Session).archivedAt }
                        .thenByDescending { it.id }
                )
            released = maxOf(released, victim.seq)
            archived.remove(victim.id)
            next.remove(victim.key)
            unreadSince.remove(victim.id)
        }
        for (entity in entities) {
            val existing = next[entity.key]
            if (
                existing != null &&
                    (existing.seq > entity.seq || read && existing.seq == entity.seq)
            )
                continue
            (entity.data as? EntityData.Machine)?.deletedSession?.let { id ->
                val key = EntityKey("session", id)
                next.remove(key)
                work.remove(key)
                unreadSince.remove(id)
                archived.remove(id)
                released = maxOf(released, entity.seq)
                deletionRevision++
                if (!reset) archiveRevision++
            }
            if (
                entity.data is EntityData.RemovedSchedule ||
                    entity.data is EntityData.RemovedMissionThread
            ) {
                next.remove(entity.key)
                continue
            }
            if (entity.data is EntityData.RemovedProject) {
                val project = existing?.data as? EntityData.Project ?: continue
                removedProjects[entity.id] = project.name
                val dropped =
                    next.values.filter {
                        it.key == entity.key ||
                            (it.data as? EntityData.Session)?.project == entity.id
                    }
                for (gone in dropped) {
                    next.remove(gone.key)
                    work.remove(gone.key)
                    unreadSince.remove(gone.id)
                    archived.remove(gone.id)
                }
                deletionRevision++
                if (!reset) archiveRevision++
                continue
            }
            if (entity.inRemoved(removedProjects)) continue
            if (entity.data is EntityData.Project) removedProjects.remove(entity.id)
            if (next.size == MAX_ENTITIES && existing == null) {
                if (archived.isNotEmpty()) release()
                else if (read || (entity.data as? EntityData.Session)?.archivedAt != null) continue
                else return tooManyEntities()
            }
            if (!reset && entity.data is EntityData.Project && existing?.data != entity.data)
                archiveRevision++
            if (entity.busy()) revision++
            val session = entity.data as? EntityData.Session
            if (session != null) {
                val previous = existing?.data as? EntityData.Session
                if (previous?.archivedAt != null) archived.remove(entity.id)
                if (session.archivedAt != null) archived[entity.id] = entity
                if (
                    !read &&
                        !reset &&
                        (previous?.archivedAt != session.archivedAt ||
                            session.archivedAt != null &&
                                (previous?.title != session.title ||
                                    previous.project != session.project))
                )
                    archiveRevision++
                if (!session.unread) unreadSince.remove(entity.id)
                else if (previous?.unread != true || previous == session)
                    unreadSince[entity.id] = entity.seq
            }
            next[entity.key] = entity
            if (archived.size > MAX_ARCHIVED_SESSIONS) release()
        }
        if (reset && old.cursor?.epoch == cursor.epoch) {
            for (entity in old.entities.values) {
                val project = entity.data as? EntityData.Project ?: continue
                if (entity.key in next) continue
                removedProjects[entity.id] = project.name
                deletionRevision++
            }
        }
        fun lostWork(entity: Entity): Boolean {
            if (!entity.busy() || entity.inRemoved(removedProjects)) return false
            val replacement =
                next[entity.key] ?: return entity.key !in deleted || entity.seq >= cursor.seq
            return !replacement.coversWork(entity.seq)
        }
        if (
            (old.cursor?.epoch == cursor.epoch && old.entities.values.any(::lostWork)) ||
                held.any {
                    it.epoch == cursor.epoch && it.seq <= cursor.seq && it.entities.any(::lostWork)
                }
        ) {
            invalidate()
            return null
        }
        for (key in deleted) if ((work[key] ?: cursor.seq) < cursor.seq) work.remove(key)
        releasedThrough = released
        busy = next.values.any { it.busy() }
        mutableSnapshot.value =
            DirectorySnapshot(
                cursor,
                Collections.unmodifiableMap(next),
                Collections.unmodifiableMap(unreadSince),
                if (reset) old.reset + 1 else old.reset,
                archiveRevision,
                Collections.unmodifiableMap(removedProjects),
                deletionRevision,
            )
        return null
    }
}

/** The first pause before a directory reply that could not be read is asked for again. */
private const val FIRST_RETRY_MS = 2_000L
private const val LAST_RETRY_MS = 60_000L
