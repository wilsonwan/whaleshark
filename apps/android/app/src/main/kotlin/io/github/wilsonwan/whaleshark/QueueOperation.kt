package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success

internal enum class QueueAction {
    EDIT,
    SEND_NOW,
    REMOVE,
}

internal fun Failure.sendFailure(draft: Draft) =
    when {
        code == ErrorCodes.QUEUE_FULL ->
            "The queue is full. Wait for a reply, or remove a queued message."
        code == ErrorCodes.NOT_FOUND && lost(draft).isNotEmpty() ->
            "An attachment is no longer on the computer. Attach it again, or send without it."
        code == ErrorCodes.NOT_FOUND && draft.attachments.isNotEmpty() ->
            "The session or an attachment was not found. Check the session and reattach missing files."
        else -> displayMessage()
    }

internal const val UNCERTAIN_REMOVAL = "$LOST_REPLY Check the queue before resending."

internal fun Failure.removalFailure() =
    when {
        replyLost -> UNCERTAIN_REMOVAL
        code == ErrorCodes.ALREADY_SENT -> "That message was already sent to the agent."
        code == ErrorCodes.NOT_FOUND -> "That message is no longer waiting."
        else -> displayMessage()
    }

private fun Failure.lost(draft: Draft) =
    draft.chips.filter {
        "No attachment has the id \"${it.ready?.id}\"" in message
    }

/** Whether the change to a queued message was refused because the queue no longer has it. */
internal fun Failure.leftQueue(draft: Draft) =
    when (code) {
        ErrorCodes.ALREADY_SENT -> !message.startsWith("The attachment ")
        ErrorCodes.NOT_FOUND -> lost(draft).isEmpty()
        else -> false
    }

/** Marks the attachments of [draft] that the server said it does not have. */
internal fun Failure.markLost(draft: Draft) {
    if (code == ErrorCodes.NOT_FOUND) lost(draft).forEach(UploadChip::lose)
}

internal fun QueueEntry.asDraft() =
    Draft(text, chips = attachments.map { UploadChip(it, again = it.id in reused.orEmpty()) })

internal class QueueOperation(
    private val owner: ComposerState,
    private val connection: Connected,
    private val agent: String,
    private val entry: QueueEntry,
    private val action: QueueAction,
) {
    private val machine = owner.machine
    private val message = entry.asDraft()
    val needsDraft = action != QueueAction.REMOVE
    var recovery: Draft? = null
        private set

    private fun canSendNow(row: EntityData.Session) =
        !row.running &&
            message.sendable &&
            message.attachmentProblem(machine.agents.agent(connection, agent)) == null

    fun eligible(dispatch: Boolean = false): Boolean {
        val row = owner.live(connection) ?: return false
        if (
            row.agent != agent ||
                entry.kind != "follow-up" ||
                !machine.queue.contains(owner, connection, entry)
        )
            return false
        if (!needsDraft) return true
        if (owner.dictating) return false
        if (dispatch && !owner.reserved) return false
        return action != QueueAction.SEND_NOW || canSendNow(row)
    }

    suspend fun run() {
        val removed =
            owner.dispatch(
                connection,
                eligible = { eligible(dispatch = true) },
                onLost = {
                    if (needsDraft)
                        recovery =
                            Draft(message.text, chips = message.chips, uncertainRemoval = true)
                    owner.warnOfLostReply(it.removalFailure())
                },
            ) {
                unqueue(owner.id, entry.id, entry.revision ?: 0)
            } ?: return
        if (removed is Failure || machine.queue.contains(owner, connection, entry))
            machine.queue.refresh(owner, connection)
        if (removed is Failure) {
            owner.failure = removed.removalFailure()
            return
        }
        if (!needsDraft) return
        recovery = message
        if (action != QueueAction.SEND_NOW) return
        fun stillIdle(): Boolean {
            val row = owner.live(connection) ?: return false
            return row.agent == agent && owner.reserved && canSendNow(row)
        }
        val sent =
            owner.dispatch(connection, ::stillIdle) {
                send(
                    owner.id,
                    message.text,
                    Delivery.START,
                    message.attachments,
                    again = message.chips.any { it.again },
                )
            }
        when (sent) {
            is Success -> recovery = null
            is Failure -> {
                owner.failure = sent.sendFailure(message)
                sent.markLost(message)
            }
            null -> owner.failure = "The session changed. The message is in the draft."
        }
    }
}
