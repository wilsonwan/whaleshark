package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.saved.MAX_SNOOZE_MINUTES
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal class OfflineRow(
    val row: SessionRow,
    val access: ListAccess,
    val revision: Cursor,
    val choices: List<RowAction>,
)

internal class ListChanges(
    private val machine: MachineSessions,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val directory = machine.link.directory
    private val id = machine.machineId
    private val scope = machine.scope
    private val writing = Mutex()
    private lateinit var files: ListChangeFiles
    @Volatile private var retired = false
    private var ready by mutableStateOf(false)
    private var useSavedList by mutableStateOf(true)

    private class Negotiated(val directory: DirectorySnapshot, features: List<String>) {
        val access by lazy { directory.listAccess(features) }
    }

    private var live by mutableStateOf<Negotiated?>(null)
    private val updates = MutableStateFlow(emptyList<WaitingChange>())
    var waiting by mutableStateOf(emptyList<WaitingChange>())
        private set

    var dispatching by mutableStateOf<WaitingChange?>(null)
        private set

    private var saving by mutableStateOf<String?>(null)

    fun busy(session: String) = saving == session || dispatching?.session == session

    fun retire() {
        retired = true
        ready = false
        waiting = emptyList()
    }

    suspend fun endPairing() {
        writing.withLock {
            useSavedList = false
            live = null
            val old = waiting
            waiting = emptyList()
            updates.value = emptyList()
            if (machine.rowActions.done?.cancelWaiting != null) machine.rowActions.dismissDone()
            if (old.isNotEmpty())
                machine.rowActions.problem(
                    "Skipped the waiting changes for ${machine.name} because the pairing ended."
                )
            withContext(dispatcher) {
                files.forget(id)
                machine.last?.forget()
            }
        }
    }

    private fun messageWaiting(session: String) =
        session in machine.drafts.waitingSessions(id) ||
            machine.drafts.sending(DraftKey(id, session))

    private fun access(snapshot: DirectorySnapshot) =
        if (snapshot.cursor == null) machine.last?.access?.takeIf { useSavedList }
        else live?.takeIf { it.directory === snapshot }?.access

    private fun eligible(row: SessionRow, permission: ListAccess, action: RowAction): Boolean {
        if (
            row.id in permission.blocked ||
                machine.moving.busy(row.id) ||
                row.session.archivedAt != null
        )
            return false
        return when (action) {
            RowAction.PIN,
            RowAction.UNPIN,
            RowAction.SNOOZE,
            RowAction.WAKE -> true
            RowAction.ARCHIVE ->
                !row.session.running &&
                    row.id !in permission.onlineArchive &&
                    !messageWaiting(row.id)
            else -> false
        }
    }

    fun target(row: SessionRow): OfflineRow? {
        if (
            !ready ||
                retired ||
                machine.connection != null ||
                machine.link.state.value is MachineState.NeedsPerson
        )
            return null
        val snapshot = machine.shownDirectory()
        val permission = access(snapshot) ?: return null
        val entity = snapshot.session(row.id) ?: return null
        val current = snapshot.sessionRow(entity) ?: return null
        if (!current.sameSession(row)) return null
        val revision = Cursor(permission.epoch, entity.seq)
        val choices =
            row.choices(row.session.section(now())).filter { eligible(row, permission, it) }
        return OfflineRow(row, permission, revision, choices)
    }

    fun pending(session: String) = waiting.any { it.session == session }

    val available
        get() = ready && access(machine.shownDirectory()) != null

    fun shown(snapshot: DirectorySnapshot): DirectorySnapshot {
        if (waiting.isEmpty()) return snapshot
        val origin = if (snapshot.cursor == null) access(snapshot) else null
        val server = snapshot.server ?: origin?.server
        val epoch = snapshot.cursor?.epoch ?: origin?.epoch
        val entities = snapshot.entities.toMutableMap()
        for (entry in waiting) {
            if (entry.server != server || entry.revision.epoch != epoch || entry.expired(now()))
                continue
            val key = EntityKey("session", entry.session)
            val entity = entities[key] ?: continue
            if (entry.revision.seq != entity.seq) continue
            val session = entity.data as? EntityData.Session ?: continue
            if (entry.action == RowAction.ARCHIVE && messageWaiting(entry.session)) continue
            entities[key] = entity.copy(data = entry.apply(session))
        }
        return snapshot.copy(entities = entities)
    }

    fun start(storage: ListChangeFiles, io: CoroutineDispatcher = Dispatchers.IO) {
        files = storage
        dispatcher = io
        scope.launch {
            combine(machine.link.state, directory.snapshot, directory.activity) {
                    state,
                    snapshot,
                    activity ->
                    if (state is Connected && activity.current) Negotiated(snapshot, state.features)
                    else null
                }
                .filterNotNull()
                .collect { live = it }
        }
        scope.launch {
            writing.withLock {
                val loaded =
                    try {
                        withContext(io) { storage.read(id) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        machine.rowActions.problem(
                            "Could not read the waiting changes for ${machine.name}."
                        )
                        return@launch
                    }
                if (retired) return@launch
                waiting = loaded
                updates.value = loaded
                ready = true
            }
            launch {
                machine.link.state
                    .filterIsInstance<MachineState.NeedsPerson>()
                    .filter { it.pairingEnded }
                    .collect { endPairing() }
            }
            launch {
                updates.collectLatest { entries ->
                    val wake =
                        entries.mapNotNull { it.until }.filter { it != UNTIL_WOKEN }.minOrNull()
                            ?: return@collectLatest
                    delay((wake - now()).coerceAtLeast(0))
                    writing.withLock { save(waiting.filterNot { it.expired(now()) }) }
                }
            }
            combine(
                    machine.link.state,
                    directory.snapshot,
                    directory.activity,
                    combine(updates, snapshotFlow { machine.drafts.waitingSessions(id) }, ::Pair),
                ) { state, snapshot, activity, _ ->
                    if (state is Connected && activity.current && !activity.pending)
                        state to snapshot
                    else null
                }
                .collect { current ->
                    if (retired) return@collect
                    for (change in waiting) {
                        if (retired) break
                        if (change.action == RowAction.ARCHIVE && messageWaiting(change.session)) {
                            finish(change, "A message is waiting.")
                            continue
                        }
                        val connection = current?.first ?: continue
                        if (
                            machine.connection !== connection ||
                                !directory.activity.value.current ||
                                directory.activity.value.pending
                        )
                            break
                        if (change !in waiting) continue
                        try {
                            replay(change, connection)
                        } finally {
                            dispatching = null
                        }
                    }
                }
        }
    }

    private lateinit var dispatcher: CoroutineDispatcher

    private suspend fun save(
        next: List<WaitingChange>,
        confirmed: DirectorySnapshot? = null,
        permission: ListAccess? = null,
    ): Boolean {
        if (retired) return false
        if (next == waiting) return true
        try {
            withContext(dispatcher) {
                val active = { !retired && scope.isActive }
                if (confirmed != null && permission != null)
                    machine.last?.keepConfirmed(confirmed, permission, active)
                files.write(id, next, active)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            machine.rowActions.problem(
                "Could not save the list changes for ${machine.name} on this phone. Check available storage and try again."
            )
            return false
        }
        if (retired) return false
        waiting = next
        updates.value = next
        return true
    }

    fun choose(
        target: OfflineRow,
        action: RowAction,
        until: Long? = null,
        inside: Boolean = false,
        finished: (Boolean) -> Unit = {},
    ) {
        val row = target.row
        scope.launch {
            val saved = writing.withLock {
                val confirmed = machine.shownDirectory()
                val view = shown(confirmed)
                val current = view.session(row.id)?.let(view::sessionRow) ?: return@withLock false
                val fresh = this@ListChanges.target(current) ?: return@withLock false
                if (
                    busy(row.id) ||
                        action !in target.choices ||
                        action !in fresh.choices ||
                        fresh.revision != target.revision ||
                        target.access.server != fresh.access.server
                )
                    return@withLock false
                val time = now()
                if (action == RowAction.SNOOZE) {
                    if (until == UNTIL_WOKEN) {
                        if (!fresh.access.manual) return@withLock false
                    } else if (until == null || until - time !in 1..MAX_SNOOZE_MINUTES * 60000L)
                        return@withLock false
                } else if (until != null) return@withLock false
                val change =
                    WaitingChange(fresh.access.server, fresh.revision, row.id, action, time, until)
                val original =
                    confirmed.session(row.id)?.data as? EntityData.Session ?: return@withLock false
                val before = waiting.filter { it.session == row.id }
                val next = waiting.filterNot {
                    it.session == row.id &&
                        (action == RowAction.ARCHIVE || it.property == change.property)
                }
                val after = if (change.holds(original)) next else next + change
                saving = row.id
                try {
                    if (!save(after, confirmed, fresh.access)) return@withLock false
                    machine.rowActions.saved(row, fresh.revision.epoch, action, inside, until) {
                        restore(row.id, before)
                    }
                    true
                } finally {
                    saving = null
                }
            }
            finished(saved)
        }
    }

    private fun restore(session: String, before: List<WaitingChange>) {
        scope.launch {
            writing.withLock {
                if (!busy(session))
                    save(
                        waiting.filterNot { it.session == session } +
                            before.filterNot { it.expired(now()) }
                    )
            }
        }
    }

    fun cancel(change: WaitingChange) {
        scope.launch {
            writing.withLock {
                if (dispatching != change && save(waiting - change))
                    machine.rowActions.dismissWaiting(change.session)
            }
        }
    }

    private suspend fun finish(
        change: WaitingChange,
        reason: String? = null,
        applied: Cursor? = null,
    ) {
        writing.withLock {
            if (change !in waiting) return
            val next =
                (waiting - change).map {
                    if (
                        applied != null &&
                            it.server == change.server &&
                            it.session == change.session &&
                            it.revision == change.revision
                    )
                        it.copy(revision = applied)
                    else it
                }
            val last = machine.last
            val connection = machine.connection
            if (
                (next.isEmpty() || next.any { it.session == change.session }) &&
                    last != null &&
                    connection != null &&
                    directory.activity.value.current
            ) {
                val snapshot = directory.snapshot.value
                withContext(dispatcher) {
                    val permission = snapshot.listAccess(connection.features) ?: return@withContext
                    try {
                        last.keepConfirmed(snapshot, permission) {
                            !retired && scope.isActive && directory.snapshot.value === snapshot
                        }
                    } catch (_: java.io.IOException) {}
                }
            }
            if (!save(next)) return
            machine.rowActions.dismissWaiting(change.session)
            if (reason != null) {
                val snapshot = machine.shownDirectory()
                val title =
                    snapshot.session(change.session)?.let(snapshot::sessionRow)?.isolatedTitle
                        ?: change.session
                machine.rowActions.problem(
                    "${machine.name} skipped ${change.action.label} for $title. $reason"
                )
            }
        }
    }

    private suspend fun replay(change: WaitingChange, connection: Connected) {
        val snapshot = directory.snapshot.value
        val session = change.session
        if (change.expired(now())) return finish(change)
        if (snapshot.server != change.server) return finish(change, "The computer changed.")
        if (snapshot.cursor?.epoch != change.revision.epoch)
            return finish(change, "The session list was replaced.")
        if (
            CHECKED_SESSION_LIST_WRITES !in connection.features ||
                change.until == UNTIL_WOKEN && MANUAL_WAKE !in connection.features
        )
            return finish(change, "The server no longer supports this change.")
        val entity = snapshot.session(session)
        if (entity == null && change.action == RowAction.ARCHIVE) {
            val result = machine.actions.write(connection) { send(getSessions(listOf(session))) }
            if (result is SessionResult.Success) {
                val archived = result.value.sessions.singleOrNull()?.data as? EntityData.Session
                if (result.value.epoch == change.revision.epoch && archived?.archivedAt != null)
                    return finish(change)
            } else if (result !is SessionResult.Failure || result.replyLost || result.code == null)
                return
        }
        if (entity == null) return finish(change, "The session is no longer listed.")
        val row =
            snapshot.sessionRow(entity) ?: return finish(change, "The session is no longer listed.")
        if (change.holds(row.session)) return finish(change)
        if (entity.seq != change.revision.seq)
            return finish(change, "The session changed on the computer.")
        val permission = access(snapshot) ?: snapshot.listAccess(connection.features)
        if (permission == null || !eligible(row, permission, change.action))
            return finish(change, "The session is no longer eligible.")
        var applied: Cursor? = null
        val result =
            machine.actions.write(connection) {
                writing.withLock {
                    if (
                        !directory.activity.value.current ||
                            directory.activity.value.pending ||
                            change.expired(now()) ||
                            retired ||
                            change !in waiting ||
                            change.action == RowAction.ARCHIVE && messageWaiting(session)
                    )
                        return@write null
                    dispatching = change
                    machine.rowActions.dismissWaiting(session)
                }
                val (reply, revision) =
                    directory.withSessionChange(session, change.revision) { send(change.call()) }
                applied = revision
                reply
            }
        when (result) {
            is SessionResult.Success -> finish(change, applied = applied)
            is SessionResult.Failure ->
                if (!result.replyLost && result.code != null)
                    finish(change, result.displayMessage())
            null -> Unit
        }
    }
}
