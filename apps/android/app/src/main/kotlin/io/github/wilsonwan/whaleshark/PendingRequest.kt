package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal const val ENDED_REQUEST = "This request was already answered or has ended."

internal class SecretDispatch {
    class Submission(val value: String?)

    private val pending = AtomicReference<Submission?>()

    private var disposed = false

    fun prepare(value: String?): Boolean {
        if (disposed) return false
        pending.set(Submission(value))
        return true
    }

    fun dispose() {
        disposed = true
        discard()
    }

    fun take() = pending.getAndSet(null)

    fun discard() {
        pending.set(null)
    }
}

internal const val NEWER_REQUEST = "This request needs a newer version of the app."

internal data class Response(val selected: Set<String> = emptySet(), val written: Draft = Draft()) {
    fun choose(option: String, multiple: Boolean) =
        when {
            !multiple -> Response(setOf(option))
            option in selected -> copy(selected = selected - option)
            else -> copy(selected = selected + option)
        }

    fun write(text: String, multiple: Boolean): Response {
        val edit = written.edit(text, ProtocolLimits.MAX_WRITTEN_LENGTH)
        return copy(
            selected = if (multiple || edit.attempted != null) selected else emptySet(),
            written = edit,
        )
    }

    fun answer() = QuestionAnswer(selected.toList(), written.text.takeUnless { it.isBlank() })
}

internal class PendingRequest(private val composer: ComposerState, val summary: SessionRequest) {
    private val machine = composer.machine
    private var read: Job? = null
    private var paused: Pair<Connected, RequestDetails.Questions>? = null
    private var source by mutableStateOf<Connected?>(null)
    private var result by mutableStateOf<SessionResult<RequestDetails>?>(null)
    private var uncertain by mutableStateOf<Connected?>(null)
    var closed by mutableStateOf(false)
        private set

    var busy by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var responses by mutableStateOf(emptyList<Response>())
        private set

    var announced = false
    var sheet by mutableStateOf<RequestDetails.Secret?>(null)
        private set

    fun show(connection: Connected, details: RequestDetails.Secret) {
        if (!busy && current(connection) && confirmed(connection) == details) {
            failure = null
            sheet = details
        }
    }

    fun dismiss() {
        sheet = null
    }

    fun disposeSheet() {
        val directory = machine.link.directory.snapshot.value
        val row = directory.session(composer.id)?.data as? EntityData.Session
        if (
            sheet != null &&
                !busy &&
                directory.cursor?.epoch == composer.epoch &&
                row != null &&
                row.state != SessionState.NEEDS_YOU
        )
            failure = ENDED_REQUEST
        dismiss()
    }

    fun confirmed(connection: Connected) =
        (details(connection) as? SessionResult.Success)?.value as? RequestDetails.Secret

    fun update(index: Int, edit: (Response) -> Response) {
        if (!busy && !closed && index in responses.indices)
            responses = responses.toMutableList().also { it[index] = edit(it[index]) }
    }

    fun details(connection: Connected) = result.takeIf {
        !closed && source === connection && uncertain !== connection
    }

    fun pause(connection: Connected?) {
        val questions =
            (result as? SessionResult.Success)?.value as? RequestDetails.Questions ?: paused?.second
        val edited = responses.any { it.selected.isNotEmpty() || !it.written.empty }
        if (connection == null || source !== connection || questions == null || !edited) {
            leave()
            return
        }
        paused = connection to questions
        connect(null)
    }

    fun discardIfDisconnected(connection: Connected?) {
        if (paused != null && paused?.first !== connection) leave()
    }

    fun leave(ended: Boolean = false) {
        paused = null
        if (ended && !busy && (sheet != null || failure == ENDED_REQUEST))
            composer.failure = ENDED_REQUEST
        dismiss()
        connect(null)
        responses = emptyList()
    }

    fun connect(connection: Connected?) {
        if (source === connection || closed) return
        read?.cancel()
        source = connection
        result = null
        if (connection != null) retry(connection)
    }

    var onClosed: (() -> Unit)? = null

    fun checkTimeline() {
        val store = machine.timeline.value ?: return
        if (store.session != composer.id || closed) return
        val snapshot = store.snapshot.value
        if (snapshot.cursor?.epoch != composer.epoch) return
        val content = snapshot.items.lastOrNull { it.seq == summary.seq }?.content ?: return
        val item = content as? ItemContent.Request
        if (item.isClosed()) {
            if (!busy && sheet != null) failure = ENDED_REQUEST
            close()
            return
        }
        val confirmed =
            (result as? SessionResult.Success)?.value as? RequestDetails.Secret ?: return
        if (snapshot.current && (item?.request != summary.id || item.details != confirmed)) {
            dismiss()
            result =
                SessionResult.Failure(
                    if (content == ItemContent.Unknown) NEWER_REQUEST
                    else "The details of this request could not be found."
                )
        }
    }

    fun timelineClosed(): Boolean {
        val store = machine.timeline.value ?: return false
        if (store.session != composer.id) return false
        val snapshot = store.snapshot.value
        if (snapshot.cursor?.epoch != composer.epoch) return false
        val item =
            snapshot.items.lastOrNull { it.seq == summary.seq }?.content as? ItemContent.Request
                ?: return false
        return item.isClosed()
    }

    private fun ItemContent.Request?.isClosed() =
        this?.request == summary.id && outcome != RequestOutcome.OPEN

    private fun close(notify: Boolean = true) {
        dismiss()
        paused = null
        closed = true
        if (notify) onClosed?.invoke()
        read?.cancel()
        result = null
        responses = emptyList()
    }

    private fun current(connection: Connected): Boolean {
        checkTimeline()
        return matchesSession(connection)
    }

    private fun matchesSession(connection: Connected): Boolean {
        val session = composer.live(connection)
        return !closed &&
            source === connection &&
            composer.request === this &&
            session?.state == SessionState.NEEDS_YOU &&
            session.request == summary
    }

    fun retry(connection: Connected) {
        if (!current(connection) || read?.isActive == true) return
        if (summary.kind !in setOf("approval", "question", "trust", "secret")) {
            result = SessionResult.Failure(NEWER_REQUEST)
            return
        }
        result = null
        read =
            machine.scope.launch {
                val next = machine.actions.requestDetails(composer.id, summary)
                if (!current(connection)) return@launch
                if (next is SessionResult.Success) {
                    val questions = next.value as? RequestDetails.Questions
                    if (paused != null && paused?.second != questions) responses = emptyList()
                    paused = null
                    if (questions != null && responses.isEmpty())
                        responses = List(questions.questions.size) { Response() }
                }
                if (sheet != null && (next as? SessionResult.Success)?.value != sheet) dismiss()
                result = next
            }
    }

    fun answer(connection: Connected, answer: Answer) {
        if (busy || !current(connection)) return
        val details = (details(connection) as? SessionResult.Success)?.value ?: return
        if (!answer.matches(details)) return
        if (
            answer is Answer.Questions &&
                (responses.any { it.written.attempted != null } ||
                    answer.answers != responses.map { it.answer() })
        )
            return
        send(connection) { answer(composer.id, summary, answer) }
    }

    fun secret(
        connection: Connected,
        details: RequestDetails.Secret,
        dispatch: SecretDispatch,
        value: String?,
    ) {
        if (busy || !current(connection) || confirmed(connection) != details) return
        if (value == null && sheet != null) return
        if (
            value != null &&
                (sheet != details || !validSecret(value) || '\n' in value || '\r' in value)
        )
            return
        if (!dispatch.prepare(value)) return
        send(connection, dispatch) {
            val submission = dispatch.take() ?: return@send null
            if (confirmed(connection) != details || (submission.value != null && sheet != details))
                return@send null
            secret(composer.id, summary, details, submission.value)
        }
    }

    private fun send(
        connection: Connected,
        dispatch: SecretDispatch? = null,
        action: suspend SessionActions.Writes.() -> SessionResult<Unit>?,
    ) {
        if (!reserve(connection)) {
            dispatch?.discard()
            return
        }
        machine.scope.launch {
            var sent: SessionResult<Unit>? = null
            try {
                sent =
                    machine.actions.write(connection) {
                        if (matchesSession(connection) && !timelineClosed()) action() else null
                    }
            } finally {
                dispatch?.discard()
                finish(connection, sent)
            }
        }
    }

    fun uncertainOn(connection: Connected) = uncertain === connection

    fun reserve(connection: Connected): Boolean {
        checkTimeline()
        if (busy || closed || uncertainOn(connection) || composer.request !== this) return false
        busy = true
        failure = null
        return true
    }

    fun finish(connection: Connected, sent: SessionResult<Unit>?, notify: Boolean = true) {
        busy = false
        if (composer.request !== this || closed) return
        when (sent) {
            null -> Unit
            is SessionResult.Success -> close(notify)
            is SessionResult.Failure -> {
                val ended =
                    sent.code == ErrorCodes.REQUEST_CLOSED || sent.code == ErrorCodes.NOT_FOUND
                failure =
                    if (sent.replyLost) {
                        uncertain = connection
                        LOST_ANSWER
                    } else if (summary.kind == "secret") {
                        if (ended) ENDED_REQUEST else "The answer could not be sent."
                    } else sent.message
                if (ended) close(notify)
            }
        }
    }
}

internal const val LOST_ANSWER = "The connection was lost before the answer was confirmed."
