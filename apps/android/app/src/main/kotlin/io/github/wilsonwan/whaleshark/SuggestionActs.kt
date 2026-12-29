package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.Entity
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.ThreadSuggestion
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The server lists a thread as waiting for a moment also when there is room for it. */
private const val LINE_SETTLES = 400L

private const val START_TAKES = 120_000L
private const val OUTCOME_STAYS = 4_000L

internal enum class SuggestionAct {
    START,
    CHANGE,
    PUT_AWAY,
    BRING_BACK,
}

/** Why something the person did to the [threads] had no effect. */
@Immutable internal class SuggestionFailure(val threads: Set<String>, val words: String)

@Immutable
internal class SuggestionNotice(val place: String, val threads: List<String>, val words: String)

/** The call while it is on its way, then its answer until the directory catches up. */
@Immutable
internal data class SuggestionProgress(
    val act: SuggestionAct? = null,
    val answer: MissionThreadState? = null,
    val starting: Boolean = false,
)

private class SuggestionPress(val act: SuggestionAct, val seq: Long?) {
    var answer by mutableStateOf<MissionThreadState?>(null)
    var settled by mutableStateOf(false)

    fun isOver(now: Entity?): Boolean {
        val answer = answer ?: return false
        if (now == null) return seq != null
        if (now.seq == seq) return false
        val thread = now.data as? EntityData.MissionThread ?: return false
        return when {
            act != SuggestionAct.START -> true
            thread.session != null -> true
            thread.state == MissionThreadState.QUEUED -> settled || thread.suggestion.isStarting
            else ->
                thread.state != MissionThreadState.SUGGESTED ||
                    thread.suggestion?.failed == true ||
                    answer == MissionThreadState.SUGGESTED
        }
    }

    fun progress(now: Entity?): SuggestionProgress {
        if (answer != null && (settled || answer != MissionThreadState.QUEUED))
            return SuggestionProgress(answer = answer)
        val thread = now?.data as? EntityData.MissionThread
        val failed = now?.seq != seq && thread?.suggestion?.failed == true
        return SuggestionProgress(act, starting = act == SuggestionAct.START && !failed)
    }
}

internal val ThreadSuggestion?.isStarting
    get() = this?.starting == true

internal fun DirectorySnapshot.threadEntity(id: String) = entities[EntityKey("mission-thread", id)]

/**
 * All that the person does to suggested threads on one connection. What is done to different
 * threads runs side by side, and nothing is sent twice by itself.
 */
@Stable
internal class SuggestionActs(private val machine: MachineSessions) {
    private val presses = mutableStateMapOf<String, SuggestionPress>()
    private val failures = mutableStateListOf<SuggestionFailure>()
    private val started = mutableSetOf<String>()
    private val resumes = mutableStateMapOf<String, String?>()
    private val watching = mutableMapOf<String, MutableStateFlow<List<String>>>()
    private val notices = mutableStateListOf<SuggestionNotice>()

    var directory by mutableStateOf(machine.shownDirectory())
        private set

    var connected by mutableStateOf(machine.connection != null)
        private set

    fun observe() {
        val next = machine.shownDirectory()
        val changed = next.cursor != null && directory.cursor?.epoch != next.cursor?.epoch
        directory = next
        connected = machine.connection != null
        if (!connected || next.cursor == null) return
        for (id in resumes.toMap().keys) if (next.mission(id)?.pausedAt == null) resumes.remove(id)
        for ((id, press) in presses.toMap()) if (
            press.answer != null && (changed || press.isOver(next.threadEntity(id)))
        )
            presses.remove(id)
    }

    fun resuming(mission: String) = resumes.containsKey(mission) && resumes[mission] == null

    fun resumeFailure(mission: String) = resumes[mission]

    fun resume(mission: String) {
        val connection = machine.connection ?: return
        if (MISSION_PAUSE !in connection.features || resuming(mission)) return
        val paused = machine.shownDirectory().mission(mission)?.pausedAt ?: return
        resumes[mission] = null
        machine.scope.launch {
            val result = machine.actions.missions(connection, Missions.pause(mission, false))
            if (
                result is SessionResult.Failure &&
                    machine.shownDirectory().mission(mission)?.pausedAt == paused
            )
                resumes[mission] = result.missionMessage()
        }
    }

    /**
     * The tasks that are open, by the page. A turn of the phone may put a page elsewhere in the
     * window, so they are not kept with their place there.
     */
    val reading = mutableStateMapOf<String, OpenTask>()

    fun outcomes(place: String) = notices.filter { it.place == place }

    fun progress(thread: String): SuggestionProgress? =
        presses[thread]?.progress(directory.threadEntity(thread))

    fun failuresOf(threads: Collection<String>) = failures.filter { failure ->
        failure.threads.any(threads::contains)
    }

    /** Whether the thread was started here, so that the person expects the line that says so. */
    fun startedHere(thread: String) =
        thread in started || presses[thread]?.act == SuggestionAct.START

    fun dismiss(failure: SuggestionFailure) {
        failures.remove(failure)
    }

    private fun forget(threads: Collection<String>) {
        for (thread in threads) watching.remove(thread)?.let { group -> group.value -= thread }
        notices.removeAll { notice -> notice.threads.any(threads::contains) }
        failures.removeAll { failure -> failure.threads.any(threads::contains) }
    }

    /** Starts those of the [threads] that are not on their way yet, with one call. */
    fun start(mission: String, threads: List<String>, place: String, done: () -> Unit = {}) {
        val current = machine.shownDirectory()
        val parts = machine.missions.desk(mission).detail?.parts.orEmpty()
        val free =
            threads.distinct().filter { thread ->
                val progress = progress(thread)
                val listed = current.threadOf(mission, thread)
                val part = parts.find { it.id == thread }
                progress?.act == null &&
                    suggestionStand(listed, part = part, answer = progress?.answer).startable
            }
        if (free.isEmpty()) return
        val before = free.associateWith { current.threadEntity(it)?.seq }
        send(
            mission,
            free,
            SuggestionAct.START,
            MISSION_SUGGESTIONS,
            Missions.startThreads(mission, free),
            { answer -> answer.associate { it.id to it.state } },
        ) {
            started += free
            tell(mission, free, before, place)
            done()
        }
    }

    /**
     * Changes the task that was [before] when the person began, or whatever it is now with null.
     * [conflict] is called when it was not that any more.
     */
    fun change(
        mission: String,
        thread: String,
        task: String,
        before: String?,
        conflict: () -> Unit,
        saved: () -> Unit,
    ) =
        send(
            mission,
            listOf(thread),
            SuggestionAct.CHANGE,
            MISSION_SUGGESTIONS,
            Missions.changeTask(mission, thread, task, before),
            conflict = conflict,
            done = saved,
        )

    fun putAway(mission: String, thread: String, away: Boolean, place: String) =
        send(
            mission,
            listOf(thread),
            if (away) SuggestionAct.PUT_AWAY else SuggestionAct.BRING_BACK,
            MISSION_THREAD_EDITS,
            Missions.dismissThread(mission, thread, away),
            {
                mapOf(
                    thread to
                        if (away) MissionThreadState.ARCHIVED else MissionThreadState.SUGGESTED
                )
            },
        ) {
            val name = machine.shownDirectory().nameOf(thread)
            say(place, listOf(thread), if (away) "Put away $name" else "Brought back $name")
        }

    private fun <T> send(
        mission: String,
        threads: List<String>,
        act: SuggestionAct,
        feature: String,
        call: SessionCall<T>,
        states: (T) -> Map<String, MissionThreadState> = { emptyMap() },
        conflict: (() -> Unit)? = null,
        done: () -> Unit,
    ) {
        val connection = machine.connection
        val current = machine.link.directory.snapshot.value
        val project = current.mission(mission)
        if (threads.any { progress(it)?.act != null }) return
        forget(threads)
        if (connection == null || project == null) {
            failures += SuggestionFailure(threads.toSet(), "Not connected.")
            return
        }
        if (MISSION_SUGGESTIONS !in connection.features || feature !in connection.features) {
            failures += SuggestionFailure(threads.toSet(), MISSIONS_UPDATE)
            return
        }
        if (project.pausedAt != null || project.archivedAt != null) return
        val own = threads.associateWith { SuggestionPress(act, current.threadEntity(it)?.seq) }
        presses += own
        machine.scope.launch {
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Success -> {
                    if (act == SuggestionAct.CHANGE) end(own)
                    else {
                        val now = states(result.value)
                        for ((thread, press) in own) {
                            val state = now[thread]
                            if (state != null) press.answer = state
                            else {
                                presses.remove(thread)
                                failures += SuggestionFailure(setOf(thread), MISSION_LOST)
                            }
                        }
                    }
                    observe()
                    if (act == SuggestionAct.START && own.values.all { it.answer == null })
                        return@launch
                    done()
                    if (act == SuggestionAct.START) {
                        delay(LINE_SETTLES)
                        for (press in own.values) press.settled = true
                        observe()
                    }
                }
                is SessionResult.Failure -> {
                    end(own)
                    if (conflict != null && result.code == "conflict" && !result.replyLost)
                        conflict()
                    else {
                        val reason =
                            if (result.replyLost) result.missionMessage() else result.message
                        failures += SuggestionFailure(threads.toSet(), reason)
                    }
                }
            }
        }
    }

    private fun end(own: Map<String, SuggestionPress>) {
        for ((thread, press) in own) if (presses[thread] === press) presses -= thread
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun tell(
        mission: String,
        threads: List<String>,
        before: Map<String, Long?>,
        place: String,
    ) {
        val remaining = MutableStateFlow(threads)
        for (thread in threads) watching[thread] = remaining
        machine.scope.launch {
            try {
                val (ids, words) =
                    withTimeoutOrNull(START_TAKES) {
                        machine.link.directory.snapshot
                            .combine(remaining) { directory, ids ->
                                ids to directory.outcomeOf(mission, ids, before)
                            }
                            .distinctUntilChanged()
                            .transformLatest { (ids, words) ->
                                if (ids.isNotEmpty()) delay(LINE_SETTLES)
                                if (words != null) emit(ids to words)
                            }
                            .first { (ids, _) -> ids == remaining.value }
                    } ?: return@launch
                if (ids.isNotEmpty()) say(place, ids, words)
            } finally {
                for (thread in threads) watching.remove(thread, remaining)
            }
        }
    }

    fun say(place: String, threads: List<String>, words: String) {
        val notice = SuggestionNotice(place, threads, words)
        notices += notice
        machine.scope.launch {
            delay(OUTCOME_STAYS)
            notices -= notice
        }
    }
}

private fun DirectorySnapshot.nameOf(thread: String) =
    revealHidden(missionThread(thread)?.title.orEmpty().oneLine()).text.ifBlank { "The thread" }

/** What came of starting the [threads], or null while one is still being started. */
private fun DirectorySnapshot.outcomeOf(
    mission: String,
    threads: List<String>,
    before: Map<String, Long?>,
): String? {
    val now = threads.map {
        if (threadEntity(it)?.seq == before[it]) return null
        it to (threadOf(mission, it) ?: return null)
    }
    val waits = now.filter { (_, thread) -> thread.waitsForRoom }
    val failed = now.filter { (_, thread) -> thread.suggestion?.failed == true }
    val begun = now.filter { (_, thread) -> thread.session != null }
    if (waits.size + failed.size + begun.size < now.size) return null
    fun names(some: List<Pair<String, EntityData.MissionThread>>) =
        some.singleOrNull()?.let { nameOf(it.first) } ?: "${some.size} threads"
    return buildList {
            if (begun.isNotEmpty())
                add(
                    if (begun.size == 1) "Started the thread ${names(begun)}"
                    else "Started ${names(begun)}"
                )
            if (waits.isNotEmpty())
                add(
                    "${names(waits)} ${if (waits.size == 1) "starts" else "start"} when there is room"
                )
            if (failed.isNotEmpty()) add("Could not start ${names(failed)}")
            failed.singleOrNull()?.let { (_, thread) -> add(revealHidden(thread.about).text) }
        }
        .filter { it.isNotBlank() }
        .joinToString(". ")
}

private val EntityData.MissionThread.waitsForRoom
    get() = session == null && state == MissionThreadState.QUEUED && !suggestion.isStarting
