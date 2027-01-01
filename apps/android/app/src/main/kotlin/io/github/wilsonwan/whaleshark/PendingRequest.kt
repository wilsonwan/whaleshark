package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.PAUSED_REFUSAL
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineStart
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

    fun write(text: String, multiple: Boolean) =
        write(written.edit(text, ProtocolLimits.MAX_WRITTEN_LENGTH), multiple)

    fun write(edit: Draft, multiple: Boolean) =
        copy(
            selected = if (multiple || edit.attempted != null) selected else emptySet(),
            written = edit,
        )

    fun answer() =
        QuestionAnswer(
            selected.toList(),
            written.text.takeUnless { it.isBlank() },
            written.attachments,
        )
}

internal class PendingRequest(private val composer: ComposerState, val summary: SessionRequest) {
    private val machine = composer.machine
    val connection
        get() = machine.machineId

    private var read: Job? = null
    private var source by mutableStateOf<Connected?>(null)
    private var result by mutableStateOf<SessionResult<RequestDetails>?>(null)
    private var uncertain by mutableStateOf<Connected?>(null)
    var closed by mutableStateOf(false)
        private set

    var busy by mutableStateOf(false)
        private set

    val pause
        get() = machine.missions.pauses.holding(composer.id)

    val able
        get() = !busy && pause?.holds != true

    fun pauseFailure() =
        machine.link.directory.snapshot.value.pausedProjectOf(composer.id)?.let {
            SessionResult.Failure(PAUSED_REFUSAL, ErrorCodes.PROJECT_PAUSED)
        }

    /** The choice that a pause of the project kept from being sent. */
    var unsent by mutableStateOf<String?>(null)
        private set

    private var submitting: String? = null

    /** Whether the request is over, and only the reply to an answer is waited for. */
    private var endsLater = false

    var failure by mutableStateOf<String?>(null)
        private set

    var responses by mutableStateOf(emptyList<Response>())
        private set

    var addingTo by mutableStateOf<Int?>(null)
    val picking = mutableStateSetOf<Int>()
    val waitingForFiles
        get() = responses.indices.any { waitingForFiles(it) }

    fun waitingForFiles(index: Int) =
        index in picking || responses[index].written.chips.any { it.ready == null }

    var announced = false
    var collapsed by mutableStateOf(false)
    /** The id of the choice that says how far a yes reaches, once one was picked. */
    var reach by mutableStateOf<String?>(null)
    val instead = InsteadBox(composer, this)

    internal inner class AnswerBox(val index: Int, val question: Question) :
        InlineBox(composer.machine, ProtocolLimits.MAX_WRITTEN_LENGTH) {
        override val sending
            get() = busy

        override val canDictate
            get() = able && super.canDictate

        override val shown
            get() = !closed && index in responses.indices && fields[index] === this

        override val place
            get() = instead.place.takeIf { shown && instead.shown }

        /** The choice that the words of a dictation took the place of, while that goes on. */
        private var displaced: Pair<ComposerDictation.Attempt, Set<String>>? = null

        override var draft: Draft
            get() = responses.getOrNull(index)?.written ?: Draft()
            set(value) {
                update(index) { current ->
                    val attempt = machine.dictation.current(this).takeUnless { question.multiple }
                    if (attempt != null && current.selected.isNotEmpty())
                        displaced = attempt to current.selected
                    val next = current.write(value, question.multiple)
                    displaced
                        ?.takeIf { it.first === attempt && value.empty }
                        ?.let { next.copy(selected = it.second) } ?: next
                }
            }
    }

    private val fields = mutableMapOf<Int, AnswerBox>()

    fun field(index: Int, question: Question): AnswerBox =
        fields[index]?.takeIf { it.question == question }
            ?: AnswerBox(index, question).also { fields[index] = it }

    val spokenAnswer
        get() = if (machine.dictation.busy) fields.values.find { it.dictating } else null

    fun sendAnswers(connection: Connected, inWords: Boolean) {
        fun submit() {
            if (inWords) update(0) { it.withoutChoice() }
            answer(connection, Answer.Questions(responses.map { it.answer() }))
        }
        val box = spokenAnswer
        if (box == null) submit() else box.finish(::submit)
    }

    /** Whether the person wants to answer the only question in own words. */
    var writes by mutableStateOf(false)

    /** The choice that a press sends, until that answer is refused. */
    var picked by mutableStateOf<String?>(null)
        private set

    /** What was written before a choice was pressed instead, until that answer is taken. */
    private var aside: Response? = null
    private val saved =
        AnswerKey(machine.machineId, composer.id, checkNotNull(composer.epoch), summary)

    fun photoDestination(index: Int) =
        listOf(
            saved.machine,
            saved.session,
            saved.request,
            saved.epoch,
            saved.at.toString(),
            index.toString(),
        )

    var sheet by mutableStateOf<RequestDetails.Secret?>(null)
        private set

    init {
        machine.drafts.answers.opened(saved)
    }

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

    fun attachmentAgent(): Agent? {
        val connection = source ?: return null
        if (ANSWER_ATTACHMENTS !in connection.features || !matchesSession(connection)) return null
        return composer
            .live(connection)
            ?.let { machine.agents.agent(connection, it.agent) }
            ?.takeIf { it.images || it.files }
    }

    fun attach(index: Int, files: List<PickedFile>, errors: List<String>) {
        val agent = attachmentAgent()
        val connection = source
        val asked = (result as? SessionResult.Success)?.value as? RequestDetails.Questions
        val question = asked?.questions?.getOrNull(index)
        val current = responses.getOrNull(index)
        if (
            agent == null ||
                connection == null ||
                busy ||
                current == null ||
                question?.written != true ||
                machine.closing()
        ) {
            files.forEach { it.release() }
            return
        }
        val accepted = current.written.chips.toMutableList()
        val messages = errors.toMutableList()
        for (file in files) {
            val chip = UploadChip(file)
            val problem = chip.rejection(accepted, agent)
            if (problem == null) accepted.add(chip)
            else {
                chip.discard()
                messages.add(problem)
            }
        }
        failure = messages.takeIf { it.isNotEmpty() }?.joinToString(" ")
        val added = accepted.drop(current.written.chips.size)
        if (added.isEmpty()) return
        update(index) {
            it.copy(
                selected = if (question.multiple) it.selected else emptySet(),
                written = it.written.withChips(accepted),
            )
        }
        added.forEach { chip -> chip.upload(machine, connection) { composer.session()?.agent } }
    }

    fun retryFile(index: Int, chip: UploadChip) {
        val connection = source ?: return
        val agent = attachmentAgent() ?: return
        val chips = responses.getOrNull(index)?.written?.chips ?: return
        if (busy || chip !in chips || chip.state !is ChipState.Failed) return
        failure = chip.rejection(chips - chip, agent)
        if (failure == null) chip.upload(machine, connection) { composer.session()?.agent }
    }

    fun keepReply(asked: RequestDetails.Questions, text: String) {
        val answers = machine.drafts.answers
        responses = listOf(answers.of(saved, asked).single().write(text, false))
        answers.keep(saved, asked, responses)
    }

    fun update(index: Int, edit: (Response) -> Response) {
        if (!busy && !closed && index in responses.indices)
            responses =
                responses.toMutableList().also {
                    val before = it[index]
                    it[index] = edit(before)
                    (before.written.chips - it[index].written.chips.toSet()).forEach(
                        UploadChip::discard
                    )
                }
        val asked = (result as? SessionResult.Success)?.value as? RequestDetails.Questions
        if (asked != null) machine.drafts.answers.keep(saved, asked, responses)
    }

    fun details(connection: Connected) = result.takeIf {
        !closed && source === connection && uncertain !== connection
    }

    fun leave(ended: Boolean = false) {
        spokenAnswer?.cancel()
        if (ended) end()
        if (ended && !busy && (sheet != null || failure == ENDED_REQUEST))
            composer.failure = ENDED_REQUEST
        addingTo = null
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

    private fun close(notify: Boolean = true, taken: Boolean = false) {
        spokenAnswer?.cancel()
        dismiss()
        closed = true
        end(taken)
        if (notify) onClosed?.invoke()
        read?.cancel()
        result = null
        responses = emptyList()
    }

    /** Moves the words that no answer took to the message box, once no answer is on its way. */
    private fun end(taken: Boolean = false) {
        endsLater = busy
        if (busy) return
        val answers = machine.drafts.answers
        val words = answers.written(saved) + instead.draft.text
        val chips = answers.chips(saved)
        if (taken) chips.forEach(UploadChip::discard)
        answers.forget(saved)
        instead.forget()
        if (taken && summary.kind == "question") machine.drafts.markHandled(saved)
        if (!taken) machine.returnWords(saved, summary.kind, words, chips)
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
                    responses = questions?.let { machine.drafts.answers.of(saved, it) }.orEmpty()
                }
                if (sheet != null && (next as? SessionResult.Success)?.value != sheet) dismiss()
                result = next
            }
    }

    fun answer(connection: Connected, answer: Answer) {
        if (!able || !current(connection)) return
        val details = (details(connection) as? SessionResult.Success)?.value ?: return
        if (!answer.matches(details)) return
        if (answer is Answer.Dismiss) spokenAnswer?.cancel()
        if (
            answer is Answer.Questions &&
                (waitingForFiles ||
                    responses.any { it.written.attempted != null } ||
                    answer.answers != responses.map { it.answer() })
        )
            return
        submitting =
            when (answer) {
                is Answer.Approval -> answer.choice
                is Answer.Trust -> answer.trusted.toString()
                Answer.Dismiss -> "dismiss"
                is Answer.Questions -> picked
            }
        send(connection, details) { answer(composer.id, summary, answer) }
    }

    /** Answers the only question with [option]. What was written goes to the message box then. */
    fun pick(connection: Connected, option: String) {
        if (!able || closed) return
        spokenAnswer?.cancel()
        val before = responses.singleOrNull() ?: return
        aside = before
        picked = option
        responses = listOf(Response(setOf(option)))
        answer(connection, Answer.Questions(responses.map { it.answer() }))
        if (!busy) takeBack()
    }

    private fun takeBack() {
        aside?.takeIf { responses.isNotEmpty() }?.let { responses = listOf(it) }
        aside = null
        picked = null
    }

    fun secret(
        connection: Connected,
        details: RequestDetails.Secret,
        dispatch: SecretDispatch,
        value: String?,
    ) {
        if (!able || !current(connection) || confirmed(connection) != details) return
        if (value == null && sheet != null && (details.mcp == null || sheet != details)) return
        if (
            value != null &&
                (sheet != details ||
                    !validSecret(value) ||
                    (details.mcp != null && !validSecretValue(value)) ||
                    '\n' in value ||
                    '\r' in value)
        )
            return
        if (!dispatch.prepare(value)) return
        send(connection, details, dispatch) {
            val submission = dispatch.take() ?: return@send null
            if (confirmed(connection) != details || (submission.value != null && sheet != details))
                return@send null
            secret(composer.id, summary, details, submission.value)
        }
    }

    private fun send(
        connection: Connected,
        shown: RequestDetails,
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
                        val fresh = machine.actions.requestDetails(composer.id, summary)
                        when {
                            !matchesSession(connection) || timelineClosed() -> null
                            fresh is SessionResult.Failure -> SessionResult.Failure(fresh.message)
                            fresh != SessionResult.Success(shown) ->
                                SessionResult.Failure("This request has changed.")
                            else -> pauseFailure() ?: action()
                        }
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
        if (!able || closed || uncertainOn(connection) || composer.request !== this) return false
        busy = true
        failure = null
        unsent = null
        return true
    }

    fun finish(
        connection: Connected,
        sent: SessionResult<Unit>?,
        notify: Boolean = true,
        wordsTaken: Boolean = sent is SessionResult.Success,
        choice: String? = submitting,
    ) {
        busy = false
        val taken = wordsTaken && aside?.written?.empty != false
        val paused = (sent as? SessionResult.Failure)?.code == ErrorCodes.PROJECT_PAUSED
        if (paused) unsent = choice
        submitting = null
        if (sent !is SessionResult.Success) takeBack()
        if (sent is SessionResult.Success) composer.noteAnswered()
        if (endsLater) end(taken)
        if (composer.request !== this || closed) return
        when (sent) {
            null -> Unit
            is SessionResult.Success -> close(notify, taken)
            is SessionResult.Failure -> {
                val missingFile =
                    sent.code == ErrorCodes.NOT_FOUND &&
                        responses.any { it.written.chips.isNotEmpty() }
                val ended =
                    sent.code == ErrorCodes.REQUEST_CLOSED ||
                        (sent.code == ErrorCodes.NOT_FOUND && !missingFile)
                failure =
                    if (sent.replyLost) {
                        uncertain = connection
                        LOST_ANSWER
                    } else if (missingFile) {
                        "An attachment is no longer on the computer. Attach it again."
                    } else if (summary.kind == "secret" && !paused) {
                        if (ended) ENDED_REQUEST else "The answer could not be sent."
                    } else sent.message
                if (ended) close(notify, taken)
            }
        }
    }
}

internal const val LOST_ANSWER = "The connection was lost before the answer was confirmed."

internal fun MachineSessions.returnWords(
    key: AnswerKey,
    kind: String,
    words: List<String>,
    chips: List<UploadChip>,
) {
    val text = words.filter { it.isNotBlank() }.joinToString("\n")
    if (text.isEmpty() && chips.isEmpty()) return
    val asked = if (kind == "question") "question" else "request"
    val why = "The $asked no longer waits for an answer. What you wrote is in the box."
    scope.launch(start = CoroutineStart.UNDISPATCHED) {
        drafts.giveBack(
            key.box,
            Draft(text, chips = chips),
            why,
            failed = false,
            answer = key.takeIf { kind == "question" },
        )
    }
}
