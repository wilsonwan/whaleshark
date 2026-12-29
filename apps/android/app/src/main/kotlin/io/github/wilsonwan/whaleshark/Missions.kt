package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MISSIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_MOVES
import io.github.wilsonwan.whaleshark.protocol.MISSION_NAMES
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_USAGE
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.MissionText
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.StartedThread
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal const val MISSIONS_UPDATE = "The server on this connection is too old for projects."
internal const val MISSION_LOST = "The connection was lost. Check before you try again."
private const val TEXT_CONFLICT = "It was changed in the meantime. Close it to see the new text."

internal fun SessionResult.Failure.missionMessage() =
    when {
        replyLost -> MISSION_LOST
        code == "conflict" -> TEXT_CONFLICT
        else -> message
    }

/** One project as last read, and what the person does to it. One thing is done at a time. */
internal class MissionDesk(private val machine: MachineSessions, val id: String) {
    var detail by mutableStateOf<MissionDetail?>(null)
        private set

    /** The project as the server gave it last, also with an answer that has no parts. */
    var mission by mutableStateOf<Mission?>(null)
        private set

    /** Whether the project was made here and nothing of its chat was read yet. */
    var fresh by mutableStateOf(false)
        private set

    fun made(mission: Mission) {
        this.mission = mission
        fresh = true
    }

    fun chatRead() {
        fresh = false
    }

    /** Why the project could not be read. */
    var failure by mutableStateOf<String?>(null)
        private set

    /** Why the last thing the person did had no effect. */
    var problem by mutableStateOf<String?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    var threads = ThreadsPlace(machine, id)
        private set

    /** The part that the overview is to show next, whichever was open there last. */
    var wantedTab by mutableStateOf<MissionTab?>(null)

    /** The next overview of the project starts fresh. */
    fun leave() {
        threads = ThreadsPlace(machine, id)
    }

    private val texts = mutableStateMapOf<String, MissionText>()
    private var source: Pair<Connected, Long>? = null
    private var reading = false

    fun observe(sequence: Long?, connection: Connected) {
        if (sequence == null || reading) return
        val current = connection to sequence
        if (source == current) return
        source = current
        read(connection)
    }

    fun retry() {
        val connection = machine.connection ?: return
        if (!reading) read(connection)
    }

    private fun read(connection: Connected) {
        reading = true
        failure = null
        machine.scope.launch {
            when (val result = machine.actions.missions(connection, Missions.get(id))) {
                is SessionResult.Success -> {
                    detail = result.value
                    drop(result.value.asks.mapTo(HashSet()) { it.id })
                    mission = result.value.mission
                }
                is SessionResult.Failure ->
                    if (machine.connection === connection) failure = result.missionMessage()
            }
            reading = false
            machine.missions.observe()
        }
    }

    fun change(before: MissionPlan, next: MissionPlan, saved: () -> Unit) {
        val connection = machine.connection ?: return
        val checked = MISSION_EDITS in connection.features
        val edit = Missions.change(id, before, next, checked) ?: return saved()
        val current = detail?.mission?.plan ?: return
        val other = Missions.change(id, before, current)
        if (other != null && other.params.keys.any { it != "id" && it in edit.params }) {
            problem = TEXT_CONFLICT
            return
        }
        act(edit) {
            mission = it
            saved()
        }
    }

    /** Lets the project write to others and they to it, or not. */
    fun allowMessages(allowed: Boolean) =
        act(Missions.messages(id, allowed)) { detail = detail?.copy(mission = it) }

    private val said = mutableMapOf<String, String>()
    private val unsent = mutableMapOf<String, String>()

    private fun drop(asks: Set<String>) {
        for (id in threads.words.keys - asks) unsentFor(id)?.let { unsent[id] = it }
    }

    /** Takes what was written for an ask that ended and was not what answered it. */
    fun unsentFor(ask: String): String? =
        (threads.words.remove(ask) ?: unsent.remove(ask))?.takeIf {
            it.isNotBlank() && it.trim() != said[ask]
        }

    /** Answers an ask of the coordinator with [text], or only closes it without one. */
    fun answer(
        ask: String,
        text: String?,
        failed: ((String) -> Unit)? = null,
        done: () -> Unit = {},
    ) {
        if (machine.connection == null || busy) return
        if (text != null) said[ask] = text
        act(
            Missions.answer(id, ask, text),
            {
                said.remove(ask)
                failed?.invoke(it) ?: run { problem = it }
            },
        ) {
            done()
        }
    }

    fun startThreads(threads: List<String>, started: (List<StartedThread>) -> Unit = {}) =
        suggested(Missions.startThreads(id, threads), started)

    /** [before] is the task that the person began to change. */
    fun changeTask(thread: String, task: String, before: String?, saved: () -> Unit) =
        suggested(Missions.changeTask(id, thread, task, before)) { saved() }

    private fun <T> suggested(call: SessionCall<T>, done: (T) -> Unit) {
        val connection = machine.connection ?: return
        if (MISSION_SUGGESTIONS in connection.features) act(call, done = done)
        else problem = MISSIONS_UPDATE
    }

    /** Why it had no effect goes to [failed], or without it to [problem]. */
    fun <T> act(
        call: SessionCall<T>,
        failed: ((String) -> Unit)? = null,
        done: (T) -> Unit = {},
    ) {
        val connection = machine.connection
        if (connection == null || busy) return
        busy = true
        problem = null
        machine.scope.launch {
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Success -> done(result.value)
                is SessionResult.Failure ->
                    result.missionMessage().let { failed?.invoke(it) ?: run { problem = it } }
            }
            busy = false
        }
    }

    fun dismissProblem() {
        problem = null
    }

    /** Marks the decisions as seen. The marks stay when that fails, and the next visit tries. */
    fun seen() {
        val connection = machine.connection ?: return
        val read = detail ?: return
        val newest = read.decisions.filter { it.differs }.maxOfOrNull { it.at } ?: return
        if (newest > read.mission.seenAt)
            machine.scope.launch { machine.actions.missions(connection, Missions.seen(id, newest)) }
    }

    /** The file of the memory as it is now, or null until it was read. */
    fun text(name: String): MissionText? {
        val updatedAt = detail?.files?.find { it.name == name }?.updatedAt
        return texts[name]?.takeIf { it.updatedAt == updatedAt }
    }

    /** Reads what [text] does not have. */
    suspend fun readText(name: String) {
        val connection = machine.connection ?: return
        if (detail?.files?.any { it.name == name } != true || text(name) != null) return
        when (val result = machine.actions.missions(connection, Missions.readFile(id, name))) {
            is SessionResult.Success -> texts[name] = result.value
            is SessionResult.Failure ->
                if (machine.connection === connection) problem = result.missionMessage()
        }
    }
}

/** The projects of one connection as last read, which are gone when the app ends. */
internal class MissionBook(private val machine: MachineSessions) {
    private val desks = mutableMapOf<String, MissionDesk>()
    private val viewers = mutableMapOf<String, Int>()

    /** Whether the server is too old for projects. */
    var old by mutableStateOf(false)
        private set

    /** Whether the server makes a project from only a name, as far as it said so last. */
    var names by mutableStateOf(true)
        private set

    /** Whether the server keeps a colour, as far as it said so last. */
    var looks by mutableStateOf(true)
        private set

    private var saidFiles by mutableStateOf<Boolean?>(null)

    /**
     * Whether a project can have files there, as far as the server said so last. Before it says so,
     * a project that has files tells.
     */
    val keepsFiles
        get() =
            saidFiles
                ?: machine.link.directory.snapshot.value.entities.values.any {
                    (it.data as? EntityData.Mission)?.library != null
                }

    /** Whether the server restarts coordinators, which is known until the next connection. */
    var canRestart by mutableStateOf(false)
        private set

    /**
     * Whether a session can move into a project and out again, as far as the server said so last.
     */
    var moves by mutableStateOf(false)
        private set

    /** Whether the server says what each thread used, as far as it said so last. */
    var usage by mutableStateOf(false)
        private set

    private var asks by mutableStateOf(false)

    /** The project that was made last, until it is [taken]. */
    var made by mutableStateOf<Mission?>(null)
        private set

    /** Whether a new project is on its way to the server, or its page is about to open. */
    val starting
        get() = asks || made != null

    var startProblem by mutableStateOf<String?>(null)
        private set

    val changes = MissionChanges(machine)
    val threads = ThreadActs(machine)

    /** The chat that is about to open because its project was just made. */
    var chatStart by mutableStateOf<ChatStart?>(null)

    fun desk(id: String) = desks.getOrPut(id) { MissionDesk(machine, id) }

    /** Keeps the project [id] read until the returned function is called. */
    fun open(id: String): () -> Unit {
        viewers.merge(id, 1, Int::plus)
        observe()
        return {
            viewers.compute(id) { _, count -> count?.minus(1)?.takeIf { it > 0 } }
        }
    }

    fun observe() {
        threads.observe()
        val snapshot = machine.link.directory.snapshot.value
        val connection = machine.connection ?: return
        old = MISSIONS !in connection.features
        names = MISSION_NAMES in connection.features
        saidFiles = connection.missionLibrary
        looks = connection.missionLooks
        canRestart = connection.missionRestart
        moves = MISSION_MOVES in connection.features
        usage = MISSION_USAGE in connection.features
        if (!old)
            for (id in viewers.keys.toList()) desk(id).observe(snapshot.sequence(id), connection)
    }

    private fun DirectorySnapshot.sequence(id: String) = entities[EntityKey("mission", id)]?.seq

    /** Makes a project and then adds the [files] to it. */
    fun start(plan: MissionPlan, files: List<LibraryPick<OpenFile>> = emptyList()) {
        val connection = machine.connection
        if (connection == null || starting) return
        asks = true
        startProblem = null
        machine.scope.launch {
            val call = Missions.create(plan, files.size)
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Success -> {
                    if (files.isNotEmpty()) machine.library.desk(result.value.id).adding.give(files)
                    desk(result.value.id).made(result.value)
                    made = result.value
                }
                is SessionResult.Failure -> startProblem = result.missionMessage()
            }
            asks = false
        }
    }

    fun taken() {
        made = null
    }

    fun forgetStart() {
        startProblem = null
    }
}
