package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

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

    fun update(index: Int, edit: (Response) -> Response) {
        if (!busy && !closed && index in responses.indices)
            responses = responses.toMutableList().also { it[index] = edit(it[index]) }
    }

    fun details(connection: Connected) = result.takeIf {
        !closed && source === connection && uncertain !== connection
    }

    fun leave() {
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
        if (!closed && timelineClosed()) close()
    }

    fun timelineClosed(): Boolean {
        val store = machine.timeline.value ?: return false
        if (store.session != composer.id) return false
        val snapshot = store.snapshot.value
        if (snapshot.cursor?.epoch != composer.epoch) return false
        val item =
            snapshot.items.lastOrNull { it.seq == summary.seq }?.content as? ItemContent.Request
                ?: return false
        return item.request == summary.id && item.outcome != RequestOutcome.OPEN
    }

    private fun close(notify: Boolean = true) {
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
        if (summary.kind !in setOf("approval", "question", "trust")) {
            result = SessionResult.Failure(NEWER_REQUEST)
            return
        }
        result = null
        read =
            machine.scope.launch {
                val next = machine.actions.requestDetails(composer.id, summary)
                if (!current(connection)) return@launch
                if (next is SessionResult.Success && responses.isEmpty()) {
                    val questions = next.value as? RequestDetails.Questions
                    if (questions != null) responses = List(questions.questions.size) { Response() }
                }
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
        if (!reserve(connection)) return
        machine.scope.launch {
            var sent: SessionResult<Unit>? = null
            try {
                sent =
                    machine.actions.write(connection) {
                        if (matchesSession(connection) && !timelineClosed())
                            answer(composer.id, summary, answer)
                        else null
                    }
            } finally {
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
                failure =
                    if (sent.replyLost) {
                        uncertain = connection
                        LOST_ANSWER
                    } else sent.message
                if (sent.code == ErrorCodes.REQUEST_CLOSED || sent.code == ErrorCodes.NOT_FOUND)
                    close(notify)
            }
        }
    }
}

internal const val LOST_ANSWER = "The connection was lost before the answer was confirmed."
