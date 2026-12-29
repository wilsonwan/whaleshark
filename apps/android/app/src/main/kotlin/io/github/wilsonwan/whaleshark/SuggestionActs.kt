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
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.ThreadSuggestion
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The server lists a thread as waiting for a moment also when there is room for it. */
private const val LINE_SETTLES = 400L

/** After an answer, the directory says how a thread stands well before this. */
private const val DIRECTORY_FOLLOWS = 5_000L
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

private class SuggestionPress(val act: SuggestionAct, val seq: Long?) {
    var answer by mutableStateOf<MissionThreadState?>(null)
    var settled by mutableStateOf(false)

    /** Whether the directory, which says [now] of the thread, shows what came of it. */
    fun isOver(now: Entity?): Boolean {
        val answer = answer ?: return false
        if (act == SuggestionAct.CHANGE || answer == MissionThreadState.SUGGESTED) return true
        if (now == null || now.seq == seq) return false
        val thread = now.data as? EntityData.MissionThread ?: return false
        return when {
            act != SuggestionAct.START -> true
            thread.state == MissionThreadState.QUEUED -> settled || thread.suggestion.isStarting
            else ->
                thread.state != MissionThreadState.SUGGESTED || thread.suggestion?.failed == true
        }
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

    /**
     * The tasks that are open, by the page. A turn of the phone may put a page elsewhere in the
     * window, so they are not kept with their place there.
     */
    val reading = mutableStateMapOf<String, OpenTask>()

    /** What came of the last press, for a screen reader, while it is new. */
    var outcome by mutableStateOf<String?>(null)
        private set

    /** What is on its way for a thread, of which the directory says [now]. */
    fun onItsWay(thread: String, now: Entity?): SuggestionAct? =
        presses[thread]?.takeUnless { it.isOver(now) }?.act

    fun failuresOf(threads: Collection<String>) = failures.filter { failure ->
        failure.threads.any(threads::contains)
    }

    /** Whether the thread was started here, so that the person expects the line that says so. */
    fun startedHere(thread: String) = thread in started

    fun dismiss(failure: SuggestionFailure) {
        failures.remove(failure)
    }

    /** Forgets what failed before for the [threads]. */
    fun forget(threads: Collection<String>) {
        failures.removeAll { failure -> failure.threads.any(threads::contains) }
    }

    /** Starts those of the [threads] that are not on their way yet, with one call. */
    fun start(mission: String, threads: List<String>, done: () -> Unit = {}) {
        val directory = machine.link.directory.snapshot.value
        val free = threads.filter { onItsWay(it, directory.threadEntity(it)) == null }
        if (free.isEmpty()) return
        send(
            free,
            SuggestionAct.START,
            MISSION_SUGGESTIONS,
            Missions.startThreads(mission, free),
            { answer -> answer.associate { it.id to it.state } },
        ) {
            started += free
            tell(mission, free)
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
            listOf(thread),
            SuggestionAct.CHANGE,
            MISSION_SUGGESTIONS,
            Missions.changeTask(mission, thread, task, before),
            conflict = conflict,
            done = saved,
        )

    fun putAway(mission: String, thread: String, away: Boolean) =
        send(
            listOf(thread),
            if (away) SuggestionAct.PUT_AWAY else SuggestionAct.BRING_BACK,
            MISSION_THREAD_EDITS,
            Missions.dismissThread(mission, thread, away),
        ) {
            val name = machine.shownDirectory().nameOf(thread)
            say(if (away) "Put away $name" else "Brought back $name")
        }

    private fun <T> send(
        threads: List<String>,
        act: SuggestionAct,
        feature: String,
        call: SessionCall<T>,
        states: (T) -> Map<String, MissionThreadState> = { emptyMap() },
        conflict: (() -> Unit)? = null,
        done: () -> Unit,
    ) {
        val connection = machine.connection ?: return
        val directory = machine.link.directory.snapshot.value
        if (threads.any { onItsWay(it, directory.threadEntity(it)) != null }) return
        forget(threads)
        if (feature !in connection.features) {
            failures += SuggestionFailure(threads.toSet(), MISSIONS_UPDATE)
            return
        }
        val own = threads.associateWith { SuggestionPress(act, directory.threadEntity(it)?.seq) }
        presses += own
        machine.scope.launch {
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Success -> {
                    val now = states(result.value)
                    for ((thread, press) in own) press.answer =
                        now[thread] ?: MissionThreadState.IDLE
                    done()
                    delay(LINE_SETTLES)
                    for (press in own.values) press.settled = true
                    delay(DIRECTORY_FOLLOWS)
                    end(own)
                }
                is SessionResult.Failure -> {
                    end(own)
                    if (conflict != null && result.code == "conflict" && !result.replyLost)
                        conflict()
                    else failures += SuggestionFailure(threads.toSet(), result.missionMessage())
                }
            }
        }
    }

    private fun end(own: Map<String, SuggestionPress>) {
        for ((thread, press) in own) if (presses[thread] === press) presses -= thread
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun tell(mission: String, threads: List<String>) {
        machine.scope.launch {
            val words =
                withTimeoutOrNull(START_TAKES) {
                    machine.link.directory.snapshot
                        .map { it.outcomeOf(mission, threads) }
                        .distinctUntilChanged()
                        .transformLatest { words ->
                            delay(LINE_SETTLES)
                            if (words != null) emit(words)
                        }
                        .first()
                }
            if (words != null) say(words)
        }
    }

    private fun say(words: String) {
        outcome = words
        machine.scope.launch {
            delay(OUTCOME_STAYS)
            if (outcome === words) outcome = null
        }
    }
}

private fun DirectorySnapshot.nameOf(thread: String) =
    revealHidden(missionThread(thread)?.title.orEmpty().oneLine()).text.ifBlank { "The thread" }

/** What came of starting the [threads], or null while one is still being started. */
private fun DirectorySnapshot.outcomeOf(mission: String, threads: List<String>): String? {
    val now = threads.map { it to (threadOf(mission, it) ?: return null) }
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
            failed.singleOrNull()?.let { (_, thread) -> add(thread.about) }
        }
        .filter { it.isNotBlank() }
        .joinToString(". ")
}

private val EntityData.MissionThread.waitsForRoom
    get() = session == null && state == MissionThreadState.QUEUED && !suggestion.isStarting
