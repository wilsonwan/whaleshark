package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.RunOutcome
import io.github.wilsonwan.whaleshark.protocol.SCHEDULES
import io.github.wilsonwan.whaleshark.protocol.SCHEDULE_DELIVERY
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleRun
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.changeSchedule
import io.github.wilsonwan.whaleshark.protocol.createSchedule
import io.github.wilsonwan.whaleshark.protocol.deleteSchedule
import io.github.wilsonwan.whaleshark.protocol.getSchedule
import io.github.wilsonwan.whaleshark.protocol.listScheduleRuns
import io.github.wilsonwan.whaleshark.protocol.runScheduleNow
import io.github.wilsonwan.whaleshark.protocol.turnSchedule
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

internal const val AUTOMATIONS_UPDATE = "The server on this connection is too old for automations."
internal const val AUTOMATION_REMOVED = "This automation was removed."

private const val READS_AT_ONCE = 4
private const val CONFLICT = "conflict"
private const val UNLISTED = -1L
private const val SAVE_LOST =
    "The connection was lost, and the automation may have been saved. Look at the list before you save again."

private fun SessionResult.Failure.automationMessage() =
    when {
        replyLost -> displayMessage()
        code == "busy" -> "Cannot start another run yet. $message"
        code == "not_found" -> AUTOMATION_REMOVED
        else -> message
    }

/** An automation of one connection. The [detail] is null until the current version is read. */
internal class Automation(
    val id: String,
    val data: EntityData.Schedule,
    val detail: Schedule?,
    val failure: String?,
    val enabled: Boolean,
    val changing: Boolean,
) {
    /** The session that the last run started, or null when the [directory] does not list it. */
    fun lastSessionId(directory: DirectorySnapshot): String? {
        val ran = data.lastRun?.at ?: return null
        return directory.entities.values.firstNotNullOfOrNull { entity ->
            (entity.data as? EntityData.Session)
                ?.takeIf { it.schedule == id && it.created >= ran }
                ?.let { entity.id }
        }
    }
}

/** The runs of the automation on the page, the newest first. */
internal class RunHistory(private val machine: MachineSessions, val id: String) {
    var runs by mutableStateOf(emptyList<ScheduleRun>())
        private set

    var more by mutableStateOf(false)
        private set

    var read by mutableStateOf(false)
        private set

    var busy by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    private var source: Pair<Connected, Long>? = null

    /** Reads the newest runs again when the connection or the automation changed. */
    fun observe(sequence: Long?, connection: Connected?) {
        if (sequence == null || connection == null) return
        val current = connection to sequence
        if (busy || source == current) return
        source = current
        load(connection, null)
    }

    fun add(run: ScheduleRun) {
        runs = merge(runs, listOf(run))
    }

    fun loadMore() {
        val connection = machine.connection ?: return
        if (!busy && more) load(connection, runs.lastOrNull()?.id)
    }

    fun retry() {
        val connection = machine.connection ?: return
        if (!busy) load(connection, null)
    }

    private fun load(connection: Connected, before: String?) {
        busy = true
        failure = null
        machine.scope.launch {
            when (
                val result = machine.actions.schedules(connection, listScheduleRuns(id, before))
            ) {
                is SessionResult.Success -> {
                    val fresh = result.value.runs.filter { it.schedule == id }
                    val joins = before != null || fresh.any { run -> runs.any { it.id == run.id } }
                    if (joins || !result.value.more) {
                        if (before != null || !read || !result.value.more) more = result.value.more
                        runs = merge(runs, fresh)
                    } else {
                        more = true
                        runs = fresh
                    }
                    read = true
                }
                is SessionResult.Failure ->
                    if (machine.connection === connection) failure = result.automationMessage()
            }
            busy = false
            machine.automations.observe()
        }
    }

    private fun merge(old: List<ScheduleRun>, fresh: List<ScheduleRun>) =
        (fresh + old).distinctBy { it.id }.sortedByDescending { it.startedAt }
}

/**
 * The automations of one connection as last read. They stay after the connection is lost, and are
 * gone when the app ends.
 */
internal class AutomationBook(private val machine: MachineSessions) {
    private class Read(val sequence: Long, val value: Schedule)

    /** What the person chose, until the directory is as new as [settled]. */
    private class Wanted(val enabled: Boolean, val settled: Long? = null)

    private val read = mutableStateMapOf<String, Read>()
    private val failures = mutableStateMapOf<String, String>()
    private val wanted = mutableStateMapOf<String, Wanted>()
    private val changing = mutableStateMapOf<String, Unit>()
    private val reading = mutableSetOf<String>()
    private val permits = Semaphore(READS_AT_ONCE)
    private var source: Connected? = null
    private var viewers = 0

    /** Whether the server is too old for the automations of this app. */
    var old by mutableStateOf(false)
        private set

    /** Whether the server lets a message join the running turn or go to a new agent. */
    var delivers by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var history by mutableStateOf<RunHistory?>(null)
        private set

    /** The form that is being saved. A null id is the new automation. */
    var saving by mutableStateOf<AutomationKey?>(null)
        private set

    /** The form that was saved, with the id of its automation, until the page took notice. */
    var saved by mutableStateOf<Pair<AutomationKey, String>?>(null)

    private val directory
        get() = machine.link.directory.snapshot.value

    fun name(id: String) = read[id]?.value?.name

    fun list(directory: DirectorySnapshot): List<Automation> =
        if (old) emptyList()
        else
            directory.entities.values.mapNotNull { entity ->
                (entity.data as? EntityData.Schedule)?.let { automation(entity.id, it) }
            }

    fun find(directory: DirectorySnapshot, id: String): Automation? =
        if (old) null else directory.schedule(id)?.let { automation(id, it) }

    /** The same with the version that was read last, also while a newer one is on its way. */
    fun lastRead(directory: DirectorySnapshot): List<Automation> =
        if (old) emptyList()
        else
            directory.entities.values.mapNotNull { entity ->
                (entity.data as? EntityData.Schedule)?.let {
                    automation(entity.id, it, read[entity.id]?.value)
                }
            }

    private fun automation(
        id: String,
        data: EntityData.Schedule,
        detail: Schedule? = read[id]?.value?.takeIf { it.updatedAt >= data.updatedAt },
    ) =
        Automation(
            id,
            data,
            detail,
            failures[id],
            wanted[id]?.enabled ?: data.enabled,
            id in changing,
        )

    /** Keeps every automation read until the returned function is called. */
    fun show(): () -> Unit {
        viewers++
        observe()
        return { viewers-- }
    }

    /** Keeps the runs of [id] read until the returned function is called. */
    fun open(id: String): () -> Unit {
        val opened = history?.takeIf { it.id == id } ?: RunHistory(machine, id)
        history = opened
        observe()
        return { if (history === opened) history = null }
    }

    fun observe() {
        val snapshot = directory
        val connection = machine.connection
        if (connection != null) {
            old = SCHEDULES !in connection.features
            delivers = SCHEDULE_DELIVERY in connection.features
            if (connection !== source) failures.clear()
            source = connection
        }
        if (snapshot.cursor != null) {
            read.keys.retainAll { snapshot.schedule(it) != null }
            machine.drafts.automations.retain(machine.machineId) { snapshot.schedule(it) != null }
            wanted.entries.removeAll { (id, choice) ->
                val at = snapshot.schedule(id)?.updatedAt
                at == null || choice.settled != null && at >= choice.settled
            }
        }
        if (connection == null || old) return
        history?.let { it.observe(snapshot.sequence(it.id), connection) }
        if (viewers > 0)
            for (entity in snapshot.entities.values) if (entity.data is EntityData.Schedule)
                read(entity.id, entity.seq, connection)
    }

    private fun DirectorySnapshot.sequence(id: String) = entities[EntityKey("schedule", id)]?.seq

    fun retry(id: String) {
        val connection = machine.connection ?: return
        failures.remove(id)
        read(id, directory.sequence(id) ?: return, connection)
    }

    private suspend fun readLastSession(id: String, connection: Connected) {
        val snapshot = directory
        val automation = find(snapshot, id) ?: return
        val last = automation.data.lastRun ?: return
        if (last.outcome != RunOutcome.STARTED || automation.lastSessionId(snapshot) != null) return
        val page = machine.actions.schedules(connection, listScheduleRuns(id, limit = 1))
        val run = (page as? SessionResult.Success)?.value?.runs?.firstOrNull() ?: return
        val session = run.session ?: return
        if (run.schedule != id || run.startedAt != last.at || run.outcome != last.outcome) return
        val result = machine.actions.get(connection, listOf(session))
        if (result is SessionResult.Success && connection === machine.connection) {
            val reply = result.value
            if (reply.sessions.singleOrNull()?.id == session)
                machine.link.directory.mergeSessions(reply.epoch, snapshot.reset, reply.sessions)
        }
    }

    private fun read(id: String, sequence: Long, connection: Connected) {
        if (read[id]?.sequence == sequence || id in failures || !reading.add(id)) return
        machine.scope.launch {
            val result = permits.withPermit {
                machine.actions.schedules(connection, getSchedule(id))
            }
            reading.remove(id)
            when (result) {
                is SessionResult.Success -> {
                    read[id] = Read(sequence, result.value)
                    permits.withPermit { readLastSession(id, connection) }
                }
                is SessionResult.Failure ->
                    if (machine.connection === connection && result.code != "not_found")
                        failures[id] = result.automationMessage()
                    else if (machine.connection === connection) return@launch
            }
            observe()
        }
    }

    /** The name of [id], read when it is not known. Null when it cannot be read now. */
    suspend fun learnName(id: String): String? {
        name(id)?.let {
            return it
        }
        val connection = machine.link.state.first { it is Connected } as Connected
        val result = machine.actions.schedules(connection, getSchedule(id))
        return (result as? SessionResult.Success)?.value?.name
    }

    fun turn(id: String, enabled: Boolean) {
        val before = read[id]?.value
        change(id, turnSchedule(id, enabled), { wanted[id] = Wanted(enabled) }) {
            wanted[id] = Wanted(it.enabled, it.updatedAt)
            val key = AutomationKey(machine.machineId, id)
            val form = machine.drafts.automations[key]
            if (form != null && before != null && form.base == before.fingerprint()) {
                if (it.known && it.plan == before.plan.copy(enabled = enabled))
                    machine.drafts.automations[key] = form.copy(base = it.fingerprint())
                learn(it)
            }
        }
    }

    fun runNow(id: String) =
        change(id, runScheduleNow(id)) { run -> history?.takeIf { it.id == id }?.add(run) }

    fun delete(id: String, deleted: () -> Unit) = change(id, deleteSchedule(id)) { deleted() }

    private fun learn(schedule: Schedule) {
        read[schedule.id] = Read(directory.sequence(schedule.id) ?: UNLISTED, schedule)
    }

    /**
     * Saves the form [key] with [target], or with the target as it was when that is null. An
     * automation that changed since the form was opened is read again and not written.
     */
    fun save(key: AutomationKey, target: ScheduleTarget?) {
        val connection = machine.connection ?: return
        val forms = machine.drafts.automations
        val draft = forms[key] ?: return
        if (saving != null) return
        saving = key
        failure = null
        machine.scope.launch {
            val result =
                if (key.id == null) make(connection, draft, target)
                else edit(connection, key.id, draft, target)
            when (result) {
                is SessionResult.Success ->
                    result.value?.let {
                        learn(it)
                        combine(machine.link.directory.snapshot, machine.link.state, ::Pair)
                            .first { (snapshot, state) ->
                                snapshot.schedule(it.id) != null || state !== connection
                            }
                        if (forms[key] === draft) {
                            forms.drop(key)
                            saved = key to it.id
                        }
                    }
                is SessionResult.Failure ->
                    failure =
                        when {
                            result.replyLost -> SAVE_LOST
                            key.id == null -> result.message
                            else -> result.automationMessage()
                        }
            }
            saving = null
            observe()
        }
    }

    private suspend fun make(
        connection: Connected,
        draft: AutomationDraft,
        target: ScheduleTarget?,
    ): SessionResult<Schedule?> {
        val plan = checkNotNull(AutomationValues(draft, null).plan(target))
        return machine.actions.schedules(connection, createSchedule(plan))
    }

    /** Null when the automation is no longer the one that the person changed. */
    private suspend fun edit(
        connection: Connected,
        id: String,
        draft: AutomationDraft,
        target: ScheduleTarget?,
    ): SessionResult<Schedule?> {
        val current =
            when (val result = machine.actions.schedules(connection, getSchedule(id))) {
                is SessionResult.Success -> result.value
                is SessionResult.Failure -> return result
            }
        learn(current)
        if (!current.known) return SessionResult.Success(null)
        val plan = checkNotNull(AutomationValues(draft, current).plan(target))
        val call = changeSchedule(current, plan) ?: return SessionResult.Success(current)
        if (current.fingerprint() != draft.base) return SessionResult.Success(null)
        val result = machine.actions.schedules(connection, call)
        if (result !is SessionResult.Failure || result.code != CONFLICT) return result
        val next = machine.actions.schedules(connection, getSchedule(id))
        if (next is SessionResult.Success) {
            learn(next.value)
            if (next.value.fingerprint() != draft.base) return SessionResult.Success(null)
        }
        return SessionResult.Failure("The automation just changed. Save again.")
    }

    fun dismissFailure() {
        failure = null
    }

    private fun <T> change(
        id: String,
        call: SessionCall<T>,
        begin: () -> Unit = {},
        done: (T) -> Unit,
    ) {
        val connection = machine.connection ?: return
        if (id in changing) return
        changing[id] = Unit
        failure = null
        begin()
        machine.scope.launch {
            when (val result = machine.actions.schedules(connection, call)) {
                is SessionResult.Success -> done(result.value)
                is SessionResult.Failure -> {
                    wanted.remove(id)
                    failure = result.automationMessage()
                }
            }
            changing.remove(id)
            observe()
        }
    }
}
