package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_INDEX
import io.github.wilsonwan.whaleshark.protocol.MISSION_KEPT_FILES
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionNotices
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.StandIn
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

internal const val SETTING_CONFLICT = "Changed elsewhere. This is the present value."
internal const val NAME_LONG = "The name is too long."
private const val NOT_READ = "The project could not be read, so nothing was changed. Try again."
private const val STEPS_END = 500L
private const val LIST_FOLLOWS = 5_000L
private const val CONFLICT = "conflict"

internal val SessionResult.Failure.conflicts
    get() = code == CONFLICT

/** The goal that a person gave. The server fills in one of its own until then. */
internal val Mission.ownGoal
    get() = if (StandIn.GOAL in standIn) "" else plan.goal

/** The folder that only the coordinator has, which nobody chose and which no list shows. */
internal val Mission.privateFolder
    get() = plan.folders.firstOrNull()?.takeIf { StandIn.FOLDER in standIn }

private class Pressed<T>(val value: T)

/**
 * One value in the settings of a project. What the person chooses is shown at once, and each choice
 * is sent after the ones before it. When the server refuses, the old value is back and [problem]
 * says why until the next choice.
 */
internal class Setting<T>(
    private val settings: MissionSettings,
    private val read: (Mission) -> T,
    private val settled: ((T) -> Unit)? = null,
    /** Whether the server can compare a change with this value. The phone reads it again if not. */
    private val comparable: (T) -> Boolean = { true },
    private val call: (Mission, before: T, next: T, checked: Boolean) -> SessionCall<Mission>?,
) {
    private var pressed by mutableStateOf<Pressed<T>?>(null)

    var problem by mutableStateOf<String?>(null)
        private set

    private var base: Pressed<T>? = null
    private var waiting = 0
    private var round = 0
    private var held: Pressed<T>? = null
    private var steps: Job? = null

    private val idle
        get() = waiting == 0 && held == null

    fun value(mission: Mission) = pressed.let { if (it == null) read(mission) else it.value }

    fun choose(next: T) {
        val mission = settings.mission ?: return
        if (next != value(mission)) begin(mission, next) { send(next) }
    }

    /** Confirms a choice made over [before] and calls [done] only once the server accepts it. */
    fun confirm(before: T, next: T, done: suspend () -> Unit) {
        val mission = settings.mission ?: return
        if (still(before)) begin(mission, next) { send(next, done) }
    }

    fun still(expected: T): Boolean {
        val mission = settings.mission ?: return false
        if (value(mission) == expected) return true
        problem = SETTING_CONFLICT
        return false
    }

    /** Applies [edit] to what was saved, even if an earlier edit was refused. */
    fun edit(edit: (T) -> T) {
        val mission = settings.mission ?: return
        val next = edit(value(mission))
        begin(mission, next) { send(next, edit = edit) }
    }

    /** Sends only the last one, once no other came for a moment. */
    fun step(next: T) {
        val mission = settings.mission ?: return
        begin(mission, next) {
            held = Pressed(next)
            steps?.cancel()
            steps = settings.later {
                delay(STEPS_END)
                endSteps()
            }
        }
    }

    fun endSteps() {
        val last = held ?: return
        held = null
        steps?.cancel()
        if (waiting == 0 && base?.value == last.value) settle() else send(last.value)
    }

    private fun begin(mission: Mission, next: T, how: () -> Unit) {
        if (!settings.reachable || settings.archived) return
        if (idle) base = Pressed(read(mission))
        problem = null
        pressed = Pressed(next)
        how()
    }

    private fun send(next: T, done: suspend () -> Unit = {}, edit: ((T) -> T)? = null) {
        waiting++
        val now = round
        settings.inOrder { connection ->
            val before = base
            if (now == round && before != null) {
                val target = if (edit == null) next else edit(before.value)
                val result = exchange(connection, before.value, target)
                when {
                    result is SessionResult.Success -> {
                        base = Pressed(read(result.value))
                        done()
                    }
                    result is SessionResult.Failure && result.conflicts -> {
                        settings.readAgain(connection)
                        round++
                        held = null
                        problem = SETTING_CONFLICT
                    }
                    result is SessionResult.Failure && waiting == 1 && held == null ->
                        problem = result.missionMessage()
                }
            }
            waiting--
            settle()
        }
    }

    private fun settle() {
        if (!idle) return
        pressed = null
        base = null
        if (settled != null) settings.mission?.let { settled(read(it)) }
    }

    /** Saves a text that was written over [before], after everything that waits. */
    suspend fun save(before: T, next: T): SessionResult<Mission> {
        problem = null
        val answer = CompletableDeferred<SessionResult<Mission>>()
        settings.inOrder { connection ->
            val current = settings.mission
            if (current != null && read(current) != before) {
                answer.complete(
                    if (read(current) == next) SessionResult.Success(current)
                    else SessionResult.Failure(SETTING_CONFLICT, CONFLICT)
                )
                return@inOrder
            }
            val result = exchange(connection, before, next)
            if (result is SessionResult.Failure && result.conflicts) settings.readAgain(connection)
            answer.complete(result)
        }
        return answer.await()
    }

    private suspend fun exchange(
        connection: Connected?,
        before: T,
        next: T,
    ): SessionResult<Mission> {
        if (connection == null) return SessionResult.Failure("Not connected")
        val checked = MISSION_EDITS in connection.features && comparable(before)
        if (!comparable(before) && !settings.readAgain(connection))
            return SessionResult.Failure(NOT_READ)
        val mission = settings.mission ?: return SessionResult.Failure("Not connected")
        if (settings.archived) return SessionResult.Failure(PROJECT_ARCHIVED_LINE)
        val now = read(mission)
        if (!checked && now != before && now != next)
            return SessionResult.Failure("It was changed in the meantime.", CONFLICT)
        val call = call(mission, before, next, checked) ?: return SessionResult.Success(mission)
        return settings.machine.actions.missions(connection, call).also {
            if (it is SessionResult.Success) settings.desk.took(it.value)
        }
    }
}

/** What the person does to one project in its settings, which goes on after they are closed. */
internal class MissionSettings(val machine: MachineSessions, val desk: MissionDesk) {
    val id
        get() = desk.id

    val mission
        get() = desk.detail?.mission

    val reachable
        get() = machine.connection != null

    val pause = machine.missions.pauses.of(id)
    val archived by derivedStateOf { pause.standing?.archived ?: (mission?.archivedAt != null) }

    val files by derivedStateOf { desk.detail?.files.orEmpty() }

    val keepsFiles
        get() = MISSION_KEPT_FILES in machine.missions.features

    private val line = ArrayDeque<suspend (Connected?) -> Unit>()
    private var going = false

    /** Does [act] after all that was asked before it. */
    fun inOrder(act: suspend (Connected?) -> Unit) {
        line += act
        if (going) return
        going = true
        machine.scope.launch {
            try {
                while (true) (line.removeFirstOrNull() ?: break)(machine.connection)
            } finally {
                going = false
            }
        }
    }

    fun later(act: suspend () -> Unit) = machine.scope.launch { act() }

    /** Reads the project now, and gives false when that fails. */
    suspend fun readAgain(connection: Connected?) = connection != null && desk.readAgain(connection)

    private fun <T> planned(read: (MissionPlan) -> T, put: MissionPlan.(T) -> MissionPlan) =
        Setting(this, { read(it.plan) }) { mission, before, next, checked ->
            Missions.change(id, mission.plan.put(before), mission.plan.put(next), checked)
        }

    private val title = planned({ it.title }) { copy(title = it) }
    private val naming = Mutex()
    var nameProblem by mutableStateOf<String?>(null)
        private set

    fun typeName(place: SettingsPlace, next: String) {
        nameProblem = null
        val saved = mission?.plan?.title ?: return
        val original = place.name?.original ?: saved
        place.name = TypedText(next, original).takeIf { next != saved || naming.isLocked }
    }

    suspend fun saveName(place: SettingsPlace, overwrite: Boolean = false): String? =
        naming.withLock {
            val sent = place.name ?: return@withLock null
            val name = sent.text.trim()
            val saved = mission?.plan?.title
            if (name.isEmpty() || name == saved) {
                place.name = null
                nameProblem = null
                return@withLock null
            }
            if (name.points() > MissionLimits.TITLE) return@withLock NAME_LONG
            if (saved == null || !reachable) return@withLock "Not connected"
            if (archived) return@withLock PROJECT_ARCHIVED_LINE
            if (!overwrite && sent.original != saved) return@withLock SETTING_CONFLICT
            val result = title.save(saved, name)
            if (result is SessionResult.Failure) {
                val problem = if (result.conflicts) SETTING_CONFLICT else result.missionMessage()
                if (place.name == sent) nameProblem = problem
                return@withLock problem
            }
            nameProblem = null
            place.name = place.name?.takeIf { it != sent }?.copy(original = name)
            null
        }

    val endless = planned({ it.endless }) { copy(endless = it) }
    val worker =
        Setting(this, { it.plan.worker }) { _, before, next, checked ->
            Missions.worker(id, next, before.takeIf { checked })
        }
    val maxSessions = planned({ it.maxSessions }) { copy(maxSessions = it) }
    val rules = planned({ it.rules }) { copy(rules = it) }

    /** The goal, or an empty one while nobody gave any. */
    val goal =
        Setting(this, { it.ownGoal }) { mission, before, next, checked ->
            val had = before.ifEmpty { mission.plan.goal }
            Missions.goal(id, next, had.takeIf { checked })
        }

    val look =
        Setting(this, { MissionLooks(it.plan.icon, it.color) }) { _, before, next, checked ->
            if (before == next) null
            else
                Missions.look(
                    id,
                    next.icon.takeIf { it != before.icon },
                    next.color?.wire.orEmpty().takeIf { next.color != before.color },
                    before.icon.takeIf { checked },
                    before.color?.wire.orEmpty().takeIf { checked },
                )
        }

    /** The places of the folders that were taken out since the settings opened. */
    val removedFolders = mutableStateMapOf<String, Int>()

    val folders =
        Setting<List<String>>(
            this,
            { it.plan.folders },
            settled = { saved -> saved.forEach { removedFolders -= it } },
            comparable = { it.isNotEmpty() },
        ) { _, before, next, checked ->
            Missions.folders(id, next, before.takeIf { checked })
        }

    val notices =
        Setting(this, { it.notify }) { _, before, next, checked ->
            MissionNotices.entries
                .find { it.wire == next }
                ?.let { Missions.notify(id, it, before.takeIf { checked }) }
        }

    val messages =
        Setting(this, { it.projectMessages == true }) { _, _, next, _ ->
            Missions.messages(id, next)
        }

    val continues =
        Setting(this, { it.continueAfterLimit == true }) { _, before, next, checked ->
            Missions.continueAfterLimit(id, next, before.takeIf { checked })
        }

    val models = ThreadModels(this)
    val coordinator = CoordinatorChoices(this)

    private var pinning by mutableStateOf<Boolean?>(null)
    private var pins = 0

    var pinProblem by mutableStateOf<String?>(null)
        private set

    fun pinned(session: EntityData.Session?) = pinning ?: (session?.pinnedAt != null)

    fun pin(chat: String, on: Boolean) {
        if (!reachable || archived) return
        pinning = on
        pinProblem = null
        val mine = ++pins
        inOrder { connection ->
            val result =
                when {
                    connection == null -> SessionResult.Failure("Not connected")
                    archived -> SessionResult.Failure(PROJECT_ARCHIVED_LINE)
                    machine.shownDirectory().mission(id)?.session != chat ->
                        SessionResult.Failure(SETTING_CONFLICT)
                    else ->
                        machine.actions.write(connection) { pin(chat, on) }
                            ?: SessionResult.Failure("Not connected")
                }
            if (mine != pins) return@inOrder
            if (result is SessionResult.Failure) {
                pinProblem = result.missionMessage()
                pinning = null
            } else
                later {
                    withTimeoutOrNull(LIST_FOLLOWS) {
                        machine.link.directory.snapshot.first {
                            val session = it.session(chat)?.data as? EntityData.Session
                            (session?.pinnedAt != null) == on
                        }
                    }
                    if (mine == pins) pinning = null
                }
        }
    }

    var archiving by mutableStateOf(false)
        private set

    var archiveProblem by mutableStateOf<String?>(null)
        private set

    fun archive(archived: Boolean) {
        if (!reachable || archiving) return
        archiving = true
        archiveProblem = null
        inOrder { connection ->
            val result =
                if (connection == null) SessionResult.Failure("Not connected")
                else machine.actions.missions(connection, Missions.archive(id, archived))
            when (result) {
                is SessionResult.Success -> desk.took(result.value)
                is SessionResult.Failure -> archiveProblem = result.missionMessage()
            }
            archiving = false
        }
    }

    /** The files that were removed since the settings opened, by their names. */
    val removedFiles = mutableStateMapOf<String, String>()
    val fileProblems = mutableStateMapOf<String, String>()

    private val starts = mutableMapOf<String, FolderStart>()

    fun startIn(folder: String) = starts.getOrPut(folder) { FolderStart(this, folder) }

    val context = ContextPlace()

    /** The order of the folders including the ones that can still be put back. */
    fun folderRows(folders: List<String>): List<String> {
        val rows = folders.toMutableList()
        for ((id, index) in removedFolders.entries.sortedBy { it.value }) if (id !in rows)
            rows.add(index.coerceAtMost(rows.size), id)
        return rows
    }

    fun addFolder(id: String) {
        val mission = mission ?: return
        val now = folders.value(mission)
        if (id !in now && now.size < MissionLimits.FOLDERS)
            folders.edit { if (id in it) it else it + id }
    }

    fun removeFolder(id: String) {
        val mission = mission ?: return
        val now = folders.value(mission)
        if (now.indexOf(id) < 1 || !reachable || archived) return
        removedFolders[id] = folderRows(now).indexOf(id)
        folders.edit { it - id }
    }

    fun returnFolder(id: String) {
        val mission = mission ?: return
        if (!reachable) return
        val now = folders.value(mission)
        if (id !in removedFolders || id in now || now.size >= MissionLimits.FOLDERS) return
        val order = folderRows(now)
        folders.edit { kept ->
            val before = order.takeWhile { it != id }.count { it in kept }
            if (id in kept) kept else kept.toMutableList().apply { add(before, id) }
        }
    }

    /**
     * Writes a file of the memory over the one of [since], where null is a file that is not there,
     * and removes it with a null [text].
     */
    suspend fun write(name: String, text: String?, since: Long?): SessionResult<Unit> {
        val answer = CompletableDeferred<SessionResult<Unit>>()
        inOrder { connection ->
            val result =
                when {
                    connection == null -> SessionResult.Failure("Not connected")
                    archived -> SessionResult.Failure(PROJECT_ARCHIVED_LINE)
                    text == null &&
                        (name == MISSION_INDEX || MISSION_KEPT_FILES !in connection.features) ->
                        SessionResult.Failure("This file cannot be removed.")
                    else ->
                        machine.actions.missions(
                            connection,
                            Missions.writeFile(id, name, text, since),
                        )
                }
            if (connection != null && (result is SessionResult.Success || result.conflicted()))
                desk.readAgain(connection)
            if (result is SessionResult.Success && text != null) desk.readText(name)
            answer.complete(result)
        }
        return answer.await()
    }

    fun returnFile(name: String) {
        val text = removedFiles[name] ?: return
        if (!reachable) return
        fileProblems -= name
        later {
            when (val result = write(name, text, null)) {
                is SessionResult.Success -> removedFiles -= name
                is SessionResult.Failure -> fileProblems[name] = result.missionMessage()
            }
        }
    }

    /** The settings are closed. What was removed has no way back from here any more. */
    fun closed() {
        maxSessions.endSteps()
        removedFiles.clear()
        removedFolders.clear()
        fileProblems.clear()
        nameProblem = null
        context.step = null
        context.agreed = false
    }
}

private fun SessionResult<*>.conflicted() = this is SessionResult.Failure && conflicts
