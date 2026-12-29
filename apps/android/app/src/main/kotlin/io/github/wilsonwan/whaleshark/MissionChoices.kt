package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch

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
    ARCHIVE("Archive", LineIcons.archive, "archive"),
    BRING_BACK("Bring back", LineIcons.archive, "bring back");

    /** Whether it is done to the chat and not to the project itself. */
    private val ofChat
        get() = this in setOf(PIN, UNPIN, READ, UNREAD)

    fun able(rows: List<MissionRow>) =
        rows.isNotEmpty() && rows.all { it.reachable && (!ofChat || it.chat != null) }
}

/**
 * What can be done to these projects together, in the order of the menus. An archived project is
 * never among others.
 */
internal fun List<MissionRow>.choices(): List<MissionChoice> {
    if (any { it.archived }) return listOf(MissionChoice.BRING_BACK)
    return listOf(
        if (any { !it.pinned }) MissionChoice.PIN else MissionChoice.UNPIN,
        if (any { it.unread }) MissionChoice.READ else MissionChoice.UNREAD,
        MissionChoice.ARCHIVE,
    )
}

/** The projects by [names] that the [choice] did not reach, and the reason of the first. */
internal class MissionFailure(
    private val choice: MissionChoice,
    private val names: List<String>,
    private val reason: String,
) {
    val text
        get() = "Could not ${choice.failed} ${names.joinToString { "\u201c$it\u201d" }}. $reason"
}

/** What the person does to the projects of one connection from outside of them. */
internal class MissionChanges(private val machine: MachineSessions) {
    var failure by mutableStateOf<MissionFailure?>(null)
        private set

    fun dismissFailure() {
        failure = null
    }

    fun act(choice: MissionChoice, rows: List<MissionRow>) {
        val connection = machine.connection ?: return
        failure = null
        machine.scope.launch {
            val results = rows.map { async { act(choice, it, connection) } }.awaitAll()
            val failed =
                rows.zip(results).mapNotNull { (row, result) ->
                    (result as? SessionResult.Failure)?.let { row.name to it.missionMessage() }
                }
            if (failed.isNotEmpty())
                failure = MissionFailure(choice, failed.map { it.first }, failed.first().second)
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
