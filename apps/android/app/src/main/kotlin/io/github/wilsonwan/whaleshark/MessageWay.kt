package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.Delivery
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_KEYS
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_RESTORE
import io.github.wilsonwan.whaleshark.protocol.WorktreeState
import io.github.wilsonwan.whaleshark.sessions.PAUSED_REFUSAL
import java.util.UUID

/** How a message from outside the message box goes to the agent now. */
internal sealed interface MessageWay {
    class Open(
        val connection: Connected,
        /** Null while the agents of the computer are not known. */
        val agent: Agent?,
        val delivery: Delivery?,
    ) : MessageWay

    class Closed(val why: String) : MessageWay
}

/** The way that the message box would send [what] to the [session] now. */
internal fun MachineSessions.messageWay(
    session: String,
    what: String,
    waitForEnd: Boolean = false,
): MessageWay {
    val connection = connection
    val row = link.directory.snapshot.value.session(session)?.data as? EntityData.Session
    if (connection == null || row == null) return MessageWay.Closed("Not connected to $name.")
    val pause = missions.pauses.holding(session)
    if (pause?.holds == true) return MessageWay.Closed(PAUSED_REFUSAL)
    if (pause?.standing?.archived == true) return MessageWay.Closed(PROJECT_ARCHIVED_LINE)
    val agent = agents.agent(connection, row.agent)
    val action = row.sendAction(agent)
    return when {
        row.archivedAt != null -> MessageWay.Closed("This session is archived.")
        row.worktree == WorktreeState.MISSING ->
            MessageWay.Closed(
                "Whaleshark can’t find this session’s worktree. Check its folder or start a new session."
            )
        row.worktree == WorktreeState.REMOVED && WORKTREE_RESTORE in connection.features ->
            MessageWay.Closed("The worktree was removed.")
        action == null -> MessageWay.Closed("The agent is busy. Send the $what when it is done.")
        else ->
            MessageWay.Open(connection, agent, action.preferred(connection, waitForEnd).delivery)
    }
}

internal class ReviewReply<T>(private var pending: Pair<T, String>? = null) {
    fun pendingKey(content: T) = pending?.takeIf { it.first == content }?.second

    fun key(connection: Connected, content: T): String? {
        if (MESSAGE_KEYS !in connection.features) {
            clear()
            return null
        }
        pendingKey(content)?.let {
            return it
        }
        val key = UUID.randomUUID().toString()
        pending = content to key
        return key
    }

    fun clear() {
        pending = null
    }
}
