package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MissionNotices
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch

internal const val ICON_AND_COLOR = "Icon and colour"

/** What the person can do to a project without opening it. */
internal enum class MissionChoice(
    override val label: String,
    override val icon: ImageVector,
    /** What could not be done when it fails. */
    val failed: String,
) : SwipeChoice {
    PIN("Pin", LineIcons.pin, "pin"),
    UNPIN("Unpin", LineIcons.pin, "unpin"),
    READ("Mark as read", LineIcons.circleCheck, "mark as read"),
    UNREAD("Mark as unread", LineIcons.circleDot, "mark as unread"),
    RENAME("Rename", LineIcons.pencil, "rename"),
    ICON("Icon", LineIcons.image, "change the icon of"),
    SETTINGS("Settings", LineIcons.settings, "open the settings of"),
    PAUSE("Pause", LineIcons.pause, "pause"),
    RESUME("Resume", LineIcons.play, "resume"),
    NOTICES("Notifications", LineIcons.bell, "change the notifications of"),
    /** Only in the menu of the open project, see [restartEntry]. */
    RESTART("Restart the coordinator", LineIcons.refreshCw, "restart the coordinator of"),
    ARCHIVE("Archive", LineIcons.archive, "archive"),
    BRING_BACK("Bring back", LineIcons.archive, "bring back");

    /** Whether it is done to the chat and not to the project itself. */
    private val ofChat
        get() = this in setOf(PIN, UNPIN, READ, UNREAD)

    fun labelFor(rows: List<MissionRow>) =
        if (this == ICON && rows.any { it.colors }) ICON_AND_COLOR else label

    fun able(rows: List<MissionRow>) =
        rows.isNotEmpty() &&
            (this == SETTINGS || rows.all { it.reachable && (!ofChat || it.chat != null) })
}

/**
 * What can be done to these projects together, in the order of the menus. An archived project is
 * never among others.
 */
internal fun List<MissionRow>.choices(): List<MissionChoice> {
    if (any { it.archived })
        return listOfNotNull(MissionChoice.SETTINGS.takeIf { size == 1 }, MissionChoice.BRING_BACK)
    return listOfNotNull(
        if (any { !it.pinned }) MissionChoice.PIN else MissionChoice.UNPIN,
        if (any { it.unread }) MissionChoice.READ else MissionChoice.UNREAD,
        MissionChoice.RENAME.takeIf { size == 1 },
        MissionChoice.ICON.takeIf { size == 1 },
        MissionChoice.NOTICES.takeIf { size == 1 && single().notify != null },
        MissionChoice.SETTINGS.takeIf { size == 1 },
        (if (any { !it.paused }) MissionChoice.PAUSE else MissionChoice.RESUME).takeIf {
            all { it.canPause }
        },
        MissionChoice.ARCHIVE,
    )
}

/** The projects by [names] that the [choice] did not reach, and the reason of the first. */
internal class MissionFailure(
    private val choice: MissionChoice,
    private val names: List<String>,
    private val reason: String,
    private val pausedButRunning: Boolean = false,
) {
    private val quoted
        get() = names.joinToString { "\u201c$it\u201d" }

    val text
        get() =
            if (pausedButRunning) "Something in $quoted could not be stopped. $reason"
            else "Could not ${choice.failed} $quoted. $reason"
}

/** A change of the project [id] on its way to the server, for the dialog that sent it. */
internal class MissionSaving(val id: String) {
    var busy by mutableStateOf(true)
    var done by mutableStateOf(false)
    var problem by mutableStateOf<String?>(null)

    /** Whether it failed because the project had changed. */
    var conflict by mutableStateOf(false)
}

/** What is null stays as it is, and what is empty goes. */
internal data class LookChange(val icon: String? = null, val color: String? = null)

private operator fun LookChange?.plus(later: LookChange) =
    LookChange(later.icon ?: this?.icon, later.color ?: this?.color)

internal class LookProblem(val change: LookChange, val text: String)

/** What the person does to the projects of one connection from outside of them. */
internal class MissionChanges(private val machine: MachineSessions) {
    var failure by mutableStateOf<MissionFailure?>(null)
        private set

    fun dismissFailure() {
        failure = null
    }

    /** The last change that a dialog sent, until that is closed. */
    var saving by mutableStateOf<MissionSaving?>(null)
        private set

    fun forgetSaving() {
        saving = null
    }

    /** Replaces the title that [row] shows. */
    fun rename(row: MissionRow, title: String) {
        val connection = machine.connection
        if (connection == null || saving?.busy == true) return
        val expected = row.title.takeIf { MISSION_EDITS in connection.features }
        val current = MissionSaving(row.id)
        saving = current
        machine.scope.launch {
            val call = Missions.rename(row.id, title, expected)
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Success -> current.done = true
                is SessionResult.Failure -> {
                    current.conflict = result.code == "conflict"
                    val problem = result.missionMessage()
                    if (saving === current) current.problem = problem
                    else failure = MissionFailure(MissionChoice.RENAME, listOf(row.name), problem)
                }
            }
            current.busy = false
        }
    }

    /** The connection, or null after saying that the [choice] did not reach the [rows]. */
    private fun connectionFor(choice: MissionChoice, rows: List<MissionRow>): Connected? {
        val connection = machine.connection
        failure =
            if (connection != null) null
            else MissionFailure(choice, rows.map { it.name }, "Not connected.")
        return connection
    }

    fun setNotices(row: MissionRow, notices: MissionNotices) {
        val connection = connectionFor(MissionChoice.NOTICES, listOf(row)) ?: return
        machine.scope.launch {
            val expected = row.notify.takeIf { MISSION_EDITS in connection.features }
            val result =
                machine.actions.missions(connection, Missions.notify(row.id, notices, expected))
            if (result is SessionResult.Failure)
                failure =
                    MissionFailure(
                        MissionChoice.NOTICES,
                        listOf(row.name),
                        result.missionMessage(),
                    )
        }
    }

    private val looks = mutableMapOf<String, LookChange>()
    private val sending = mutableSetOf<String>()

    /** Why the last look could not be saved, by the ids of the projects whose sheet is open. */
    val lookProblems = mutableStateMapOf<String, LookProblem>()

    /** Saves the look after the one that is on its way, so that the last one counts. */
    fun setLook(row: MissionRow, change: LookChange) {
        val connection = machine.connection ?: return
        looks[row.id] = looks[row.id] + change
        lookProblems -= row.id
        if (!sending.add(row.id)) return
        machine.scope.launch {
            var icon = row.icon
            var color = row.color?.wire.orEmpty()
            val checked = MISSION_EDITS in connection.features
            while (true) {
                val next = looks.remove(row.id) ?: break
                val call =
                    Missions.look(
                        row.id,
                        next.icon,
                        next.color,
                        icon.takeIf { checked },
                        color.takeIf { checked },
                    )
                when (val result = machine.actions.missions(connection, call)) {
                    is SessionResult.Success -> {
                        icon = result.value.plan.icon
                        color = result.value.color?.wire.orEmpty()
                    }
                    is SessionResult.Failure -> {
                        if (result.conflicts) looks -= row.id
                        val later = looks[row.id]
                        val problem =
                            if (result.conflicts) SETTING_CONFLICT else result.missionMessage()
                        if (later != null) looks[row.id] = next + later
                        else if (row.id in showsLook)
                            lookProblems[row.id] = LookProblem(next, problem)
                        else failure = MissionFailure(MissionChoice.ICON, listOf(row.name), problem)
                    }
                }
            }
            sending -= row.id
        }
    }

    private val showsLook = mutableSetOf<String>()

    /** Says that the sheet of the project is open until the returned function is called. */
    fun showLook(id: String): () -> Unit {
        showsLook += id
        return {
            showsLook -= id
            lookProblems -= id
        }
    }

    val restarts = CoordinatorRestarts(machine)

    fun act(choice: MissionChoice, rows: List<MissionRow>) {
        val connection = connectionFor(choice, rows) ?: return
        if (choice == MissionChoice.RESTART) {
            val row = rows.single()
            restarts.restart(row.id) { failure = MissionFailure(choice, listOf(row.name), it) }
            return
        }
        machine.scope.launch {
            val results = rows.map { async { act(choice, it, connection) } }.awaitAll()
            val failed =
                rows.zip(results).mapNotNull { (row, result) ->
                    (result as? SessionResult.Failure)?.let { row to it.missionMessage() }
                }
            val (stands, others) =
                failed.partition { (row) ->
                    choice == MissionChoice.PAUSE && machine.missions.pauses.of(row.id).holds
                }
            val told = others.ifEmpty { stands }
            if (told.isNotEmpty())
                failure =
                    MissionFailure(
                        choice,
                        told.map { it.first.name },
                        told.first().second,
                        pausedButRunning = others.isEmpty(),
                    )
        }
    }

    private suspend fun act(
        choice: MissionChoice,
        row: MissionRow,
        connection: Connected,
    ): SessionResult<*> {
        val archives = choice == MissionChoice.ARCHIVE
        if (archives || choice == MissionChoice.BRING_BACK)
            return machine.actions.missions(connection, Missions.archive(row.id, archives))
        if (choice == MissionChoice.PAUSE || choice == MissionChoice.RESUME)
            return machine.missions.pauses.of(row.id).change(choice == MissionChoice.PAUSE)
        val chat = row.chat ?: return SessionResult.Success(Unit)
        if (choice == MissionChoice.UNREAD) machine.reads.cancelOpening(chat)
        return machine.actions.write(connection) {
            when (choice) {
                MissionChoice.PIN,
                MissionChoice.UNPIN -> pin(chat, choice == MissionChoice.PIN)
                MissionChoice.READ -> markRead(chat)
                else -> markUnread(chat)
            }
        } ?: SessionResult.Failure("The connection was lost.")
    }
}
