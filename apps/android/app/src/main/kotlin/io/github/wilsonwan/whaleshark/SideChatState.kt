package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHATS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_KEYS
import io.github.wilsonwan.whaleshark.protocol.SideChat
import io.github.wilsonwan.whaleshark.protocol.readSideChatEvent
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import java.util.UUID
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How old the agent's copy may be when the person begins to write a first question. */
private val freshCopy = 10.seconds

internal fun Connected.offersSideChat(session: EntityData.Session, agent: Agent?) =
    SIDE_CHATS in features && agent?.sideChat == true && session.archivedAt == null

/** The side chat of a [session] and its message box, which keeps what is written in it. */
internal class SideChatState(
    override val machine: MachineSessions,
    val session: String,
    private val exact: String? = null,
) : Dictated {
    private val key =
        DraftKey(machine.machineId, SIDE_CHAT_PREFIX + session + (exact?.let { "\n$it" } ?: ""))

    var reading: Pair<Int, Int>? = null

    var wanted by mutableStateOf<QuoteLink?>(null)

    var showRequested by mutableStateOf(false)

    var chat by mutableStateOf<SideChat?>(null)
        private set

    /** The conversation of the [chat], while the person looks at it. */
    var timeline by mutableStateOf<TimelineStore?>(null)
        private set

    /** The chat that the present one took the place of, while Undo stands there. */
    var replaced by mutableStateOf<String?>(null)
        private set

    /** Whether the box should take the focus as soon as it can. */
    var wantsFocus by mutableStateOf(false)

    override var failure by mutableStateOf<String?>(null)
    override var cleanUpFailure by mutableStateOf<String?>(null)
    override var conversation: VoiceConversation? = null

    override var draft: Draft
        get() = machine.drafts[key]
        set(value) {
            machine.drafts[key] = value
        }

    override val reserved
        get() = machine.drafts.reserved(key)

    private var submitting by mutableStateOf(false)

    override val sending
        get() = submitting || machine.drafts.questionId(key) != null

    private var open by mutableStateOf(false)

    override val shown
        get() = open && machine.selected.value == session

    override val place
        get() = machine.composer?.takeIf { it.id == session }?.place

    override val input: MessageInput =
        MessageInput(
            machine,
            key,
            { !reserved },
            { null },
            { place?.project },
            go = { wanted = QuoteLink(it.item, it.seq, 0, 0) },
        ) {
            null
        }

    val working
        get() = chat?.working == true

    private var changes: Job? = null
    private var undo: Job? = null
    private var calls = 0
    private var taking = false
    private var openedAt: TimeMark? = null

    /** Shows the chat, and readies its agent now and after each new connection. */
    fun show(connection: Connected?, initial: SideChat? = null) {
        if (initial != null) {
            openedAt = machine.clock.markNow()
            chat = initial
            failure = null
        }
        if (!open) {
            open = true
            machine.composer?.let(machine.dictation::leave)
            place?.let { machine.drafts.belongsTo(key, Origin(it.project)) }
            follow()
            if (connection == null || chat?.deleted == true || initial != null)
                chat?.let { launch { read(it.id) } }
        }
        if (connection != null && initial == null && (exact != null || chat?.deleted != true))
            ready(connection)
    }

    fun hide() {
        if (!open) return
        machine.dictation.leave(this)
        input.leave()
        open = false
        wantsFocus = false
        changes?.cancel()
        forgetReplaced()
        val left = timeline ?: return
        wanted = null
        timeline = null
        machine.scope.launch { left.leave() }
    }

    private fun follow() {
        changes =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect { event ->
                    val next = readSideChatEvent(event) ?: return@collect
                    if (next.id == chat?.id && !taking) chat = next
                }
            }
    }

    private suspend fun read(id: String) {
        val before = timeline
        if (before?.session == id) return
        wanted = null
        timeline = null
        before?.close()
        val store = machine.actions.open(id, measured = false)
        if (open && chat?.id == id) timeline = store else store.close()
    }

    private suspend fun take(
        replaces: String? = null,
        call: suspend () -> SessionResult<SideChat>,
    ): SideChat? {
        val number = ++calls
        taking = true
        val result = call()
        if (number != calls) return null
        taking = false
        return when (result) {
            is SessionResult.Failure -> {
                if (replaces != null && result.code == "conflict")
                    machine.connection?.let {
                        return open(it)
                    }
                failure = result.displayMessage()
                if (open && timeline == null) chat?.let { read(it.id) }
                null
            }
            is SessionResult.Success -> {
                failure = null
                chat = result.value
                forgetReplaced()
                if (replaces != null) remember(replaces)
                if (open) read(result.value.id)
                result.value
            }
        }
    }

    private suspend fun open(connection: Connected): SideChat? {
        openedAt = machine.clock.markNow()
        val drafts = machine.drafts
        val check = if (submitting) null else drafts.questionId(key)
        val opened = take {
            machine.actions.sideChats.open(connection, session, check = check, chat = exact)
        }
        if (opened != null && check != null && check == drafts.questionId(key)) {
            drafts.finishQuestion(key, opened.accepted == true)
            drafts.saveCurrent(key)
        }
        return opened
    }

    fun recover(connection: Connected) {
        if (open || submitting || SIDE_CHAT_KEYS !in connection.features) return
        val drafts = machine.drafts
        val id = drafts.questionId(key) ?: return
        launch {
            val result = machine.actions.sideChats.received(connection, session, id)
            if (result is SessionResult.Success && id == drafts.questionId(key)) {
                drafts.finishQuestion(key, result.value)
                drafts.saveCurrent(key)
            }
        }
    }

    private fun ready(connection: Connected) {
        launch { open(connection) }
    }

    private fun launch(work: suspend () -> Unit) {
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) { work() }
    }

    private fun remember(id: String) {
        replaced = id
        undo =
            machine.scope.launch {
                delay(undoTime)
                replaced = null
            }
    }

    private fun forgetReplaced() {
        undo?.cancel()
        replaced = null
    }

    /** Has the agent read what the session said since, before a first question. */
    fun freshen() {
        val connection = machine.connection ?: return
        val old = openedAt?.let { it.elapsedNow() > freshCopy } ?: true
        if (open && chat?.empty != false && chat?.deleted != true && old) ready(connection)
    }

    /** Puts words from the session beside the question. */
    fun ask(excerpt: Excerpt) {
        if (reserved) return
        input.put(draft.withExcerpts(draft.excerpts + excerpt))
        wantsFocus = true
    }

    /** Sends what is in the box. False when it cannot be sent. */
    fun send(): Boolean {
        val connection = machine.connection ?: return false
        val written = draft
        if (
            sending ||
                reserved ||
                working ||
                (exact != null && taking) ||
                !written.sendable ||
                input.secretProblem() != null
        )
            return false
        submitting = true
        failure = null
        val drafts = machine.drafts
        val id = if (SIDE_CHAT_KEYS in connection.features) UUID.randomUUID().toString() else null
        drafts.beginQuestion(key, written, id)
        launch {
            var accepted = false
            var uncertain = false
            try {
                if (!drafts.saveCurrent(key)) {
                    failure = "Could not save the question on this device."
                    return@launch
                }
                val target = chat?.takeUnless { it.deleted } ?: open(connection)
                val sent = target?.let {
                    wanted = null
                    reading = null
                    timeline?.returnToLatest()
                    machine.actions.sideChats.send(
                        connection,
                        it.id,
                        written.message,
                        written.excerpts.quoteLinks(),
                        id,
                    )
                }
                accepted = sent is SessionResult.Success
                if (accepted) forgetReplaced()
                if (sent is SessionResult.Failure) {
                    uncertain = id != null && sent.replyLost
                    if (!uncertain) failure = sent.displayMessage()
                }
            } finally {
                if (!uncertain) drafts.finishQuestion(key, accepted)
                submitting = false
            }
            if (accepted) drafts.saveCurrent(key)
            if (uncertain) machine.connection?.let { if (open) open(it) else recover(it) }
        }
        return true
    }

    private fun write(call: suspend (Connected, String) -> SessionResult<Unit>) {
        val connection = machine.connection ?: return
        val id = chat?.id ?: return
        launch { failure = (call(connection, id) as? SessionResult.Failure)?.displayMessage() }
    }

    fun stop() = write(machine.actions.sideChats::stop)

    fun delete() = write { connection, id ->
        val before = chat
        val result = machine.actions.sideChats.delete(connection, id)
        if (result is SessionResult.Success && chat?.id == id) {
            if (chat === before) chat = before?.copy(deleted = true, working = false)
            timeline?.returnToLatest()
        }
        result
    }

    /** Starts a new chat in the place of this one. */
    fun renew() {
        val connection = machine.connection ?: return
        val before = chat?.takeUnless { it.empty || it.deleted }?.id ?: return ready(connection)
        openedAt = machine.clock.markNow()
        launch {
            take(before) { machine.actions.sideChats.open(connection, session, replace = before) }
        }
    }

    fun restore(id: String) {
        val connection = machine.connection ?: return
        launch { take { machine.actions.sideChats.restore(connection, id) } }
    }
}
