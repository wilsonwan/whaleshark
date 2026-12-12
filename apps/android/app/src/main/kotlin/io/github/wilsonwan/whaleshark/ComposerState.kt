package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Locale
import kotlinx.coroutines.launch

internal data class DraftKey(val machine: String, val session: String)

internal class Draft(val text: String = "", val attempted: Int? = null) {
    fun edit(value: String, limit: Int): Draft {
        val count = value.codePointCount(0, value.length)
        return if (count > limit) Draft(text, count) else Draft(value)
    }

    fun warning(subject: String, limit: Int) = attempted?.let {
        String.format(
            Locale.US,
            "%s are limited to %,d characters. You entered %,d.",
            subject,
            limit,
            it,
        )
    }

    val sendable
        get() = attempted == null && validMessage(text)
}

internal class Drafts {
    private var entries by mutableStateOf<Map<DraftKey, Draft>>(emptyMap())
    private val empty = Draft()

    operator fun get(key: DraftKey) = entries[key] ?: empty

    operator fun set(key: DraftKey, draft: Draft) {
        val next = entries - key
        entries =
            when {
                draft.text.isEmpty() && draft.attempted == null -> next
                next.size == 32 -> next - next.keys.first() + (key to draft)
                else -> next + (key to draft)
            }
    }
}

internal val EntityData.Session.running
    get() = state == SessionState.WORKING || state == SessionState.NEEDS_YOU

internal fun Agent.offers() =
    permissionModes
        .filter { it.mode != PermissionMode.AUTO || it.enforcedBy == ModeEnforcer.AGENT }
        .distinctBy { it.mode }
        .sortedBy { it.mode }

internal class AgentList(private val machine: MachineSessions) {
    private var source by mutableStateOf<Connected?>(null)
    private var result by mutableStateOf<SessionResult<List<Agent>>?>(null)

    fun current(connection: Connected?) = result.takeIf { connection === source }

    fun refresh(connection: Connected) {
        if (connection !== machine.connection || (source === connection && result == null)) return
        source = connection
        result = null
        machine.scope.launch {
            val read = machine.actions.agents()
            if (machine.connection === connection) result = read
        }
    }
}

internal enum class Operation {
    SEND,
    STOP,
    MODE,
}

internal class ComposerState(val machine: MachineSessions, val id: String, val epoch: String) {
    private val key = DraftKey(machine.machineId, id)
    var draft: Draft
        get() = machine.drafts[key]
        set(value) {
            machine.drafts[key] = value
        }

    private var pending by mutableStateOf(emptySet<Operation>())

    fun busy(operation: Operation) = operation in pending

    var failure by mutableStateOf<String?>(null)
    var request by mutableStateOf<PendingRequest?>(null)

    fun live(connection: Connected): EntityData.Session? {
        if (
            machine.composer !== this ||
                machine.selected.value != id ||
                machine.connection !== connection
        )
            return null
        val snapshot = machine.link.directory.snapshot.value
        if (snapshot.cursor?.epoch != epoch) return null
        return snapshot.entities[EntityKey("session", id)]?.data as? EntityData.Session
    }

    fun send(connection: Connected, sent: Draft) {
        if (sent !== draft || !sent.sendable) return
        write(connection, Operation.SEND, { !it.running }, sent) { send(id, sent.text) }
    }

    fun stop(connection: Connected, hold: SessionHold?) {
        write(connection, Operation.STOP, { it.running && it.hold == hold }) { stop(id) }
    }

    fun switch(connection: Connected, mode: PermissionMode) {
        fun offered(session: EntityData.Session): Boolean {
            val list = machine.agents.current(connection) as? SessionResult.Success ?: return false
            val offers = list.value.find { it.id == session.agent }?.offers().orEmpty()
            return session.mode != null && offers.any { it.mode == mode }
        }
        write(connection, Operation.MODE, ::offered) { setMode(id, mode) }
    }

    private fun write(
        connection: Connected,
        operation: Operation,
        allowed: (EntityData.Session) -> Boolean,
        sent: Draft? = null,
        call: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ) {
        fun eligible() = live(connection)?.let(allowed) == true
        if (busy(operation) || !eligible()) return
        pending += operation
        failure = null
        machine.scope.launch {
            try {
                val result =
                    machine.actions.write(connection) {
                        if (eligible()) call() else null
                    }
                if (
                    result is SessionResult.Success &&
                        sent != null &&
                        draft === sent &&
                        machine.link.directory.snapshot.value.cursor?.epoch == epoch
                )
                    draft = Draft()
                if (result is SessionResult.Failure) {
                    failure =
                        if (result.replyLost) "The connection was lost. The outcome is unknown."
                        else result.message
                    if (result.code == ErrorCodes.MODE_UNAVAILABLE)
                        machine.agents.refresh(connection)
                }
            } finally {
                pending -= operation
            }
        }
    }
}
