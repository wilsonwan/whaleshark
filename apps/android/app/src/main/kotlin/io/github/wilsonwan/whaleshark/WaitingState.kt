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
import kotlinx.coroutines.launch

/** Changes the queued messages of a session where the server has [QUEUE_ACTIONS]. */
internal class WaitingState(private val owner: ComposerState) {
    class Removal(entry: QueueEntry, after: List<String>, val done: Deferred<Boolean>) :
        RemovedEntry(entry, after)

    private val machine = owner.machine
    private var removals by mutableStateOf<List<Removal>>(emptyList())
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
        if (!has(connection, entry) || sends(entry)) return
        sending += entry.id
        owner.failure = null
        machine.scope.launch {
            try {
                val result = change(connection) { sendQueued(owner.id, entry.id) }
                if (result is Failure) owner.failure = result.removalFailure()
            } finally {
                sending -= entry.id
            }
        }
    }

    /** Removes [entry], which [undo] can put back for [time] milliseconds. */
    fun remove(connection: Connected, entry: QueueEntry, time: Long) {
        if (!has(connection, entry)) return
        val after = rows(connection).after(entry)
        owner.failure = null
        val done =
            machine.scope.async {
                val result = change(connection) { unqueue(owner.id, entry.id) }
                if (result is Failure) owner.failure = result.removalFailure()
                result is Success
            }
        val removal = Removal(entry, after, done)
        removals += removal
        machine.scope.launch {
            if (done.await()) delay(time)
            if (removal !in removals) return@launch
            removals -= removal
            if (done.await())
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
            if (!removal.done.await()) return@launch
            val result =
                if (connection == null) null
                else change(connection) { restoreQueued(owner.id, entry.id) }
            if (result !is Success)
                owner.giveBack(
                    entry.asDraft(),
                    "The message could not go back to its place. It is in the box.",
                )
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
