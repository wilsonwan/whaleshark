package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Changes the queued messages of a session where the server has [QUEUE_ACTIONS]. */
internal class WaitingState(private val owner: ComposerState) {
    class Removal(
        entry: QueueEntry,
        after: List<String>,
        val name: String,
        val done: Deferred<SessionResult<Unit>?>,
    ) : RemovedEntry(entry, after)

    private val machine = owner.machine
    var removals by mutableStateOf<List<Removal>>(emptyList())
        private set

    private var sending by mutableStateOf<Set<String>>(emptySet())

    fun removal(id: String) = removals.find { it.entry.id == id }

    fun sends(entry: QueueEntry) = entry.id in sending

    fun has(connection: Connected, entry: QueueEntry) =
        removal(entry.id) == null &&
            machine.queue.entries(owner, connection)?.any {
                it.id == entry.id && it.kind == "follow-up"
            } == true

    /** The messages in their order, with each removed one in its old place while it can return. */
    fun rows(connection: Connected) =
        machine.queue.entries(owner, connection)?.putBack(removals).orEmpty()

    /** Puts [entry] right before the message with the id, or at the end for null. */
    fun move(connection: Connected, entry: QueueEntry, before: String?) {
        if (!has(connection, entry)) return
        machine.queue.expect(owner, connection) { it.moved(entry, before) }
        owner.failure = null
        machine.scope.launch {
            val result = change(connection) { moveQueued(owner.id, entry.id, before) }
            if (result is Failure && result.code != ErrorCodes.NOT_FOUND)
                owner.failure = result.displayMessage()
        }
    }

    fun send(connection: Connected, entry: QueueEntry) {
        if (owner.folderRecovery.blocked || !has(connection, entry) || sends(entry)) return
        sending += entry.id
        owner.failure = null
        machine.scope.launch {
            try {
                val result =
                    change(connection) { sendQueued(owner.id, entry.id, entry.revision ?: 0) }
                if (result is Failure) owner.failure = result.removalFailure()
            } finally {
                sending -= entry.id
            }
        }
    }

    /** Removes [entry], which [undo] can put back for [time] milliseconds. */
    fun remove(connection: Connected, entry: QueueEntry, time: Long, name: String) {
        if (!has(connection, entry)) return
        val after = rows(connection).after(entry)
        owner.failure = null
        val done =
            machine.scope.async {
                val result = change(connection) { unqueue(owner.id, entry.id, entry.revision ?: 0) }
                if (result is Failure) owner.failure = result.removalFailure()
                result
            }
        val removal = Removal(entry, after, name, done)
        removals += removal
        machine.scope.launch {
            val result = done.await()
            if (result is Success || result is Failure && result.replyLost) delay(time)
            if (removal !in removals) return@launch
            removals -= removal
            if (result is Success)
                machine.queue.expect(owner, connection) { all -> all.filter { it.id != entry.id } }
        }
    }

    fun undo(removal: Removal) {
        if (removal !in removals) return
        removals -= removal
        val entry = removal.entry
        val connection = machine.connection
        if (connection != null)
            machine.queue.expect(owner, connection) { it.putBack(listOf(removal)) }
        machine.scope.launch {
            val removed = removal.done.await() ?: return@launch
            if (removed is Failure && !removed.replyLost) return@launch
            if (!restore(entry, removed is Failure))
                owner.giveBack(
                    entry.asDraft(),
                    "The message could not go back to its place. It is in the box.",
                )
        }
    }

    private suspend fun connected() =
        withTimeoutOrNull(60_000L) { machine.link.state.filterIsInstance<Connected>().first() }

    private suspend fun queued(connection: Connected, entry: QueueEntry): Boolean? {
        val queue = machine.actions.queue(connection, owner.id)
        return (queue as? Success)?.value?.any { it.id == entry.id }
    }

    private suspend fun restore(entry: QueueEntry, checkQueue: Boolean): Boolean {
        val connection = connected() ?: return false
        if (checkQueue) {
            val present = queued(connection, entry) ?: return false
            if (present) return true
        }
        val result = change(connection) { restoreQueued(owner.id, entry.id) }
        if (result !is Failure || !result.replyLost) return result is Success
        val back = connected() ?: return false
        return queued(back, entry) == true || inConversation(back, entry)
    }

    private suspend fun inConversation(connection: Connected, entry: QueueEntry): Boolean {
        var before: Long? = null
        while (true) {
            val result = machine.actions.timelinePage(connection, owner.id, before)
            val page = (result as? Success)?.value ?: return false
            if (page.items.any { it.id == entry.id && it.content is ItemContent.User }) return true
            val first = page.items.firstOrNull() ?: return false
            if (!page.older || first.time < entry.at || before != null && first.seq >= before)
                return false
            before = first.seq
        }
    }

    private suspend fun change(
        connection: Connected,
        call: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ): SessionResult<Unit>? {
        val result = owner.dispatch(connection, { true }, call = call)
        if (result !is Success) machine.queue.refresh(owner, connection)
        return result
    }
}
