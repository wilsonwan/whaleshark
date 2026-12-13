package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.launch

internal class ReadMarks(private val machine: MachineSessions) {
    private class Mark(
        val id: String,
        val connection: Connected,
        val epoch: String,
        val store: TimelineStore?,
        val seq: Long?,
        val openingVersion: Long?,
        val visible: () -> Boolean,
    )

    private val running = mutableSetOf<String>()
    @Volatile private var opening: Mark? = null
    @Volatile private var displayed: Mark? = null
    private var attempted: Pair<String, Cursor>? = null

    private val directory
        get() = machine.link.directory.snapshot.value

    fun read(id: String) {
        if (attempted?.first == id) attempted = null
        cancelOpening(id)
    }

    fun cancelOpening(id: String) {
        if (opening?.id == id) opening = null
    }

    fun open(id: String, visible: () -> Boolean) {
        opening = null
        attempted = null
        val connection = machine.connection ?: return
        val snapshot = directory
        val epoch = snapshot.cursor?.epoch ?: return
        val entity = snapshot.entities[EntityKey("session", id)] ?: return
        if (!visible() || (entity.data as? EntityData.Session)?.unread != true) return
        opening = Mark(id, connection, epoch, null, null, entity.seq, visible)
        dispatch(id)
    }

    fun show(
        store: TimelineStore,
        cursor: Cursor,
        connection: Connected,
        visible: () -> Boolean,
    ): () -> Unit {
        val mark = Mark(store.session, connection, cursor.epoch, store, cursor.seq, null, visible)
        displayed = mark
        dispatch(store.session)
        return { if (displayed === mark) displayed = null }
    }

    private fun Mark.eligible(): Boolean {
        if (machine.selected.value != id || machine.connection !== connection || !visible())
            return false
        val snapshot = directory
        if (snapshot.cursor?.epoch != epoch) return false
        val entity = snapshot.entities[EntityKey("session", id)] ?: return false
        if ((entity.data as? EntityData.Session)?.unread != true) return false
        if (store == null) return opening === this && entity.seq == openingVersion
        if (displayed !== this || machine.timeline.value !== store) return false
        val state = store.snapshot.value
        return state.current && !state.detached && state.cursor == Cursor(epoch, checkNotNull(seq))
    }

    private fun dispatch(id: String) {
        if (!running.add(id)) return
        machine.scope.launch {
            try {
                while (true) {
                    val mark =
                        opening?.takeIf { it.id == id }
                            ?: displayed?.takeIf { it.id == id }
                            ?: break
                    val key = mark.seq?.let { id to Cursor(mark.epoch, it) }
                    if (key != null && attempted == key) break
                    val result =
                        machine.actions.write(mark.connection) {
                            if (!mark.eligible()) return@write null
                            markRead(id, mark.seq)
                        }
                    if (opening === mark) opening = null
                    if (result != null && key != null && machine.selected.value == id)
                        attempted = key
                    if (displayed === mark && opening?.id != id) break
                }
            } finally {
                running.remove(id)
            }
        }
    }
}
