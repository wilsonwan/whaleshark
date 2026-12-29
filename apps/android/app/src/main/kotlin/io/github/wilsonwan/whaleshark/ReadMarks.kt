package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.launch

internal class ReadMarks(private val machine: MachineSessions) {
    private class Mark(
        val id: String,
        val connection: Connected,
        val epoch: String,
        val store: TimelineStore?,
        val seq: Long?,
        val unreadSince: Long?,
        val visible: () -> Boolean,
    )

    private val running = mutableSetOf<String>()
    @Volatile private var opening: Mark? = null
    @Volatile private var displayed: Mark? = null

    private data class Attempt(
        val id: String,
        val epoch: String,
        val seq: Long?,
        val onlyOn: Connected?,
    ) {
        fun covers(mark: Mark) =
            id == mark.id &&
                epoch == mark.epoch &&
                (seq == null || seq == mark.seq) &&
                (onlyOn == null || onlyOn === mark.connection)
    }

    private var attempted: Attempt? = null

    private val directory
        get() = machine.link.directory.snapshot.value

    fun read(id: String) {
        if (attempted?.id == id) attempted = null
        cancelOpening(id)
    }

    fun cancelOpening(id: String) {
        if (opening?.id == id) opening = null
    }

    fun open(id: String, alreadyShown: Boolean = false, visible: () -> Boolean) {
        if (alreadyShown && displayed?.eligible() != true) return
        machine.unseen.open(id)
        opening = null
        attempted = null
        val connection = machine.connection ?: return
        val snapshot = directory
        val epoch = snapshot.cursor?.epoch ?: return
        val since = snapshot.unreadSince[id] ?: return
        if (!visible()) return
        opening = Mark(id, connection, epoch, null, null, since, visible)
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
        val entity = snapshot.session(id) ?: return false
        if ((entity.data as? EntityData.Session)?.unread != true) return false
        if (store == null) return opening === this && snapshot.unreadSince[id] == unreadSince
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
                    val previous = attempted
                    if (mark.seq != null && previous?.covers(mark) == true) {
                        attempted = previous.copy(seq = mark.seq)
                        break
                    }
                    var openingCursor: Cursor? = null
                    var newest: Long? = null
                    val result =
                        machine.actions.write(mark.connection) {
                            if (!mark.eligible()) return@write null
                            if (mark.store == null)
                                openingCursor =
                                    machine.timeline.value
                                        ?.takeIf { it.session == id }
                                        ?.snapshot
                                        ?.value
                                        ?.cursor
                            newest = machine.unseen.newest(id)
                            markRead(id, mark.seq)
                        }
                    val seen = newest
                    if (result is SessionResult.Success && seen != null)
                        machine.unseen.seen(id, seen)
                    if (result != null && machine.selected.value == id) {
                        val onlyOn =
                            if (result is SessionResult.Failure && result.code == null)
                                mark.connection
                            else null
                        val key = Attempt(id, mark.epoch, mark.seq, onlyOn)
                        if (mark.seq != null) attempted = key
                        else if (result is SessionResult.Failure && opening === mark)
                            attempted =
                                key.copy(
                                    seq = openingCursor?.takeIf { it.epoch == mark.epoch }?.seq
                                )
                    }
                    if (opening === mark) opening = null
                    if (displayed === mark && opening?.id != id) break
                }
            } finally {
                running.remove(id)
            }
        }
    }
}
