package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.QueueEntry
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal class OpenQueue(private val machine: MachineSessions) {
    private class Target(val owner: ComposerState, val connection: Connected, val version: Long) {
        fun current() = owner.live(connection)?.queue?.version == version
    }

    private val reading = mutableSetOf<String>()
    private var target by mutableStateOf<Target?>(null)
    private var result by
        mutableStateOf<SessionResult<List<QueueEntry>>?>(null, referentialEqualityPolicy())

    fun current(owner: ComposerState, connection: Connected): SessionResult<List<QueueEntry>>? {
        val source = target ?: return null
        if (source.owner !== owner || source.connection !== connection || !source.current())
            return null
        return result
    }

    fun contains(owner: ComposerState, connection: Connected, entry: QueueEntry) =
        (current(owner, connection) as? SessionResult.Success)?.value?.any { it === entry } == true

    fun observe() {
        if (target?.current() == true) return
        val owner = machine.composer
        val connection = machine.connection
        val version = if (connection != null) owner?.live(connection)?.queue?.version else null
        result = null
        target =
            if (owner != null && connection != null && version != null)
                Target(owner, connection, version)
            else null
        target?.let(::read)
    }

    fun refresh(owner: ComposerState, connection: Connected) {
        if (owner.live(connection)?.queue == null) return
        target = null
        observe()
    }

    private fun read(source: Target) {
        val id = source.owner.id
        if (!reading.add(id)) return
        machine.scope.launch {
            val reply = machine.actions.queue(source.connection, id)
            reading.remove(id)
            if (source === target && source.current()) {
                result = reply
                (reply as? SessionResult.Success)?.let { source.owner.followQueue(it.value) }
            } else target?.takeIf { it.owner.id == id && it.current() }?.let(::read)
        }
    }
}
