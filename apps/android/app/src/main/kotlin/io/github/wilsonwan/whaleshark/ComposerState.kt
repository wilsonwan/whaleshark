package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Locale
import kotlinx.coroutines.launch

internal data class DraftKey(val machine: String, val session: String?)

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
    private val starts = mutableSetOf<Start>()

    inner class Start(private val source: DraftKey) : AutoCloseable {
        @Volatile private var destination: DraftKey? = null

        init {
            starts.add(this)
        }

        fun created(id: String) {
            destination = DraftKey(source.machine, id)
        }

        fun protects(key: DraftKey) = key == source || key == destination

        override fun close() {
            starts.remove(this)
        }
    }

    operator fun get(key: DraftKey) = entries[key] ?: empty

    operator fun set(key: DraftKey, draft: Draft) {
        val next = entries - key
        entries =
            when {
                draft.text.isEmpty() && draft.attempted == null -> next
                next.size == 32 -> {
                    val oldest =
                        next.keys.firstOrNull { candidate ->
                            starts.none { it.protects(candidate) }
                        } ?: return
                    next - oldest + (key to draft)
                }
                else -> next + (key to draft)
            }
    }
}

internal val EntityData.Session.running
    get() = state == SessionState.WORKING || state == SessionState.NEEDS_YOU

internal val EntityData.Session.canCompact
    get() = !running && state != SessionState.IDLE && hold == null

internal fun Agent.offers() =
    permissionModes
        .filter { it.mode != PermissionMode.AUTO || it.enforcedBy == ModeEnforcer.AGENT }
        .distinctBy { it.mode }
        .sortedBy { it.mode }

internal val Agent.displayName
    get() =
        name.oneLine().takeUnless { text ->
            text.all { it.isWhitespace() || it in hiddenCharacters }
        } ?: id

internal enum class Operation {
    SEND,
    STOP,
    MODE,
    MODEL,
    COMPACT,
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
        return session()
    }

    private fun session(): EntityData.Session? {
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

    fun changeModel(connection: Connected, shown: EntityData.Session, choice: ModelChoice) {
        fun offered(session: EntityData.Session): Boolean {
            if (session.agent != shown.agent || session.choice != shown.choice) return false
            val models = machine.models.offered(connection, session.agent) ?: return false
            return choice.offeredBy(models)
        }
        write(connection, Operation.MODEL, ::offered, agent = shown.agent) {
            setModel(id, choice.model, choice.level)
        }
    }

    var contextFor by mutableStateOf<String?>(null)
        private set

    var compactFailure by mutableStateOf<String?>(null)
        private set

    fun showContext(agent: String?) {
        contextFor = agent
        compactFailure = null
    }

    fun compact(connection: Connected, agent: String) {
        fun allowed(session: EntityData.Session) =
            session.agent == agent &&
                session.canCompact &&
                machine.agents.agent(connection, agent)?.compact == true
        write(connection, Operation.COMPACT, ::allowed, agent = agent) { compact(id) }
    }

    private fun write(
        connection: Connected,
        operation: Operation,
        allowed: (EntityData.Session) -> Boolean,
        sent: Draft? = null,
        agent: String? = null,
        call: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ) {
        fun eligible() = live(connection)?.let(allowed) == true
        if (busy(operation) || !eligible()) return
        val dialog = contextFor
        pending += operation
        if (operation == Operation.COMPACT) compactFailure = null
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
                val inDialog =
                    operation == Operation.COMPACT && dialog != null && contextFor == dialog
                if (inDialog && result is SessionResult.Success) showContext(null)
                if (result is SessionResult.Failure) {
                    if (!result.replyLost && agent != null && session()?.agent != agent)
                        return@launch
                    if (inDialog) compactFailure = result.displayMessage()
                    if (!inDialog || result.replyLost) failure = result.displayMessage()
                    if (result.code == ErrorCodes.MODE_UNAVAILABLE)
                        machine.agents.refresh(connection)
                }
            } finally {
                pending -= operation
            }
        }
    }
}
