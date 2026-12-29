package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.EntityData
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Whether the session is the coordinator of a project or works on one of its threads. */
internal val EntityData.Session.ofProject
    get() = parent == null && mission != null

private const val LOST_CONNECTION = 30_000L

/** Where what is new begins in the open conversation, if it is of a project. */
internal class Unseen(private val machine: MachineSessions, private val kept: KeptPlaces) {
    private data class Line(val session: String, val seq: Long)

    private var line by mutableStateOf<Line?>(null)
    private var looked: String? = null
    private var looking: Job? = null

    private fun row(id: String) =
        machine.link.directory.snapshot.value.session(id)?.data as? EntityData.Session

    /** The newest item that the person had seen of the session [id], or null without a line. */
    fun before(id: String) = line?.takeIf { it.session == id }?.seq

    /** Takes the place of the session [id] as it is opened, before it is marked as read. */
    fun open(id: String) {
        line = null
        look(id) { seen -> marks(id, seen) }
    }

    /**
     * As [open], when the app comes back to the front. A line that stands there stays. The
     * connection may turn out to be lost, and then only the next one tells what is new.
     */
    fun returned(id: String) {
        if (looked == id) return
        look(id) { seen ->
            val before = machine.connection
            if (!marks(id, seen))
                withTimeoutOrNull(LOST_CONNECTION) {
                    follow { known() && machine.connection !== before }
                    marks(id, seen)
                }
        }
    }

    /** Tells that the app went to the background. */
    fun away() {
        looked = null
    }

    private fun look(id: String, with: suspend (Long) -> Unit) {
        looked = id
        looking?.cancel()
        looking =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                val seen = kept.on(machine.machineId, id) ?: return@launch
                follow(::known)
                with(seen)
            }
    }

    private fun marks(id: String, seen: Long): Boolean {
        val row = row(id)
        val new = row?.ofProject == true && row.unread
        if (new) line = Line(id, seen)
        return new
    }

    private fun known() =
        machine.connection != null && machine.link.directory.activity.value.current

    /** Returns once [done], which may change with the connection and what it sends. */
    private suspend fun follow(done: () -> Boolean) {
        if (done()) return
        val directory = machine.link.directory
        combine(directory.snapshot, directory.activity, machine.link.state) { _, _, _ -> done() }
            .first { it }
    }

    /** Drops the line of a conversation that is not open any more. */
    fun observe() {
        val selected = machine.selected.value
        if (line?.session != selected) line = null
        if (looked != null && looked != selected) {
            looked = null
            looking?.cancel()
        }
    }

    fun sent(id: String) {
        if (looked == id) looking?.cancel()
        if (line?.session == id) line = null
    }

    /** The newest item of the session [id] that is on this phone, up to the end of it. */
    fun newest(id: String): Long? {
        if (row(id)?.ofProject != true) return null
        val state = machine.timeline.value?.takeIf { it.session == id }?.snapshot?.value
        return state?.takeIf { it.current && !it.detached }?.items?.lastOrNull()?.seq
    }

    /** Keeps the item [seq] of the session [id] as the newest that the person has seen. */
    fun seen(id: String, seq: Long) {
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            kept.keep(machine.machineId, id, seq)
        }
    }
}
