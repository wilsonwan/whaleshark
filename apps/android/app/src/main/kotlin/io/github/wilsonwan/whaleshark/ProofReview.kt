package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ImageSource
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ProofPicture
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.IOException
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val TOO_MANY = "${ProtocolLimits.MAX_MESSAGE_ATTACHMENTS} notes fit in one message."
private const val NOT_DRAWN = "A picture for the notes could not be made. Try again."
/** How long a page may take to say what stands at a place. */
private val elementTime = 2.seconds

/** What the person sees at the moment that they mark a place. */
internal class Marked(
    val note: ProofNote,
    /** What was shown, or null where it is a picture of the proof. */
    val still: Deferred<ByteArray>? = null,
    /** Which look at a prototype it belongs to. It may show something else at another. */
    val view: Int = 0,
)

/** A note that waits to be sent. */
internal class WaitingNote(val id: Int, val mark: Marked) {
    val note
        get() = mark.note
}

/** The note being written about [mark]. It takes the place of [changes], if any. */
internal class NoteBox(
    private val review: ProofReview,
    val mark: Marked,
    val changes: WaitingNote?,
) : Dictated {
    override val machine = review.machine
    private val key = DraftKey(machine.machineId, review.session, "proof ${review.item}")
    override var draft: Draft
        get() = machine.drafts[key]
        set(value) {
            machine.drafts[key] = value
        }

    /** What stands at the place in a prototype, once the page said it. */
    var element by mutableStateOf(mark.note.element)

    override val reserved = false
    override val sending
        get() = review.sending

    override val input =
        MessageInput(
            machine,
            key,
            { !sending && shown && !dictating },
            { null },
            { place?.project },
        ) {
            null
        }

    override var failure by mutableStateOf<String?>(null)
    override var cleanUpFailure by mutableStateOf<String?>(null)
    override var conversation: VoiceConversation? = null

    override val shown
        get() =
            review.open === this &&
                machine.proofs.shown === review &&
                machine.selected.value == review.session

    override val place
        get() =
            review.row
                ?.takeIf { it.archivedAt == null }
                ?.let {
                    DictationPlace(it.project, it.agent)
                }

    val problem
        get() =
            draft
                .edit(draft.text, ProtocolLimits.MAX_MESSAGE_LENGTH)
                .warning("Notes", ProtocolLimits.MAX_MESSAGE_LENGTH)

    /** Puts what is still spoken into the note first. */
    fun save() {
        failure = null
        fun keep(): Boolean {
            if (draft.text.isBlank()) return false
            review.keep(this)
            return true
        }
        if (dictating) machine.dictation.finishAndSend(this, ::keep) else keep()
    }

    fun forget() {
        machine.dictation.cancel(this)
        draft = Draft()
    }
}

/** One proof under review, with what the person wants to be different until it is sent. */
@Stable
internal class ProofReview(
    val machine: MachineSessions,
    val session: String,
    val item: String,
    val proof: ItemContent.Proof,
    private val file: ProofDraftFile?,
    saved: ProofDraft?,
) {
    var notes by mutableStateOf(saved?.notes.orEmpty())
        private set

    var open by mutableStateOf<NoteBox?>(null)
        private set

    /** Which picture of a comparison shows. */
    var side by mutableStateOf(ProofPicture.AFTER)

    /** Whether a touch on a prototype marks a place in it. */
    var marking by mutableStateOf(false)
        private set

    var latestPrototypeMark by mutableStateOf<Marked?>(null)
        private set

    var prototypeSize by mutableStateOf<IntSize?>(null)
        private set

    /** Where a video stands, in milliseconds. */
    var at by mutableLongStateOf(0L)

    var sending by mutableStateOf(false)
        private set

    val unreadable = saved == null
    var failure by
        mutableStateOf(if (unreadable) "Could not read the notes on this device." else null)
        private set

    private var lastId = notes.maxOfOrNull { it.id } ?: 0

    private fun content() = notes.map { it.id to it.note }

    private val replyKey = ReviewReply(saved?.key?.let { content() to it })
    private val saving = Mutex()
    val background = DraftSaving()

    init {
        saved?.editing?.let { editing ->
            val changes = notes.find { it.id == editing.id }
            val box = begin(editing.mark, changes)
            box.draft = Draft(editing.note.text)
            editing.note.picture?.let { side = it }
            editing.note.at?.let { at = it }
        }
        if (!unreadable && file != null) {
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                val changes = snapshotFlow {
                    notes to open?.let { Triple(it, it.draft.text, it.element) }
                }
                background.keep(changes.drop(1), ::persist)
            }
        }
    }

    private suspend fun persist() {
        if (file == null) return
        saving.withLock {
            val editing = open?.let { box ->
                val text = box.draft.text
                if (text.isBlank() && box.changes == null) null
                else WaitingNote(box.changes?.id ?: 0, box.markWith(text))
            }
            file.write(ProofDraft(notes, editing, replyKey.pendingKey(content())))
        }
    }

    private fun NoteBox.markWith(text: String) =
        Marked(mark.note.copy(text = text, element = element), mark.still, mark.view)

    private var view = 0

    val row
        get() = machine.link.directory.snapshot.value.session(session)?.data as? EntityData.Session

    /** The number of the note being written. */
    val number
        get() =
            open?.changes?.let { changes -> notes.indexOfFirst { it.id == changes.id } + 1 }
                ?: (notes.size + 1)

    fun picture(which: ProofPicture) =
        Picture(ImageSource.Proof(session, item, which), "${proof.title}, ${which.wire}")

    fun tryOut() {
        marking = false
        prototypeSize = null
    }

    fun mark() {
        if (marking) return
        view++
        latestPrototypeMark = null
        marking = true
    }

    /** Asks what should be different at a place of what shows now. */
    fun start(note: ProofNote, shown: Bitmap? = null, element: (suspend () -> String?)? = null) {
        if (unreadable || sending || !settle()) return
        failure = null
        if (notes.size == ProtocolLimits.MAX_MESSAGE_ATTACHMENTS) {
            failure = TOO_MANY
            return
        }
        val still = shown?.let {
            machine.scope.async { withContext(machine.worker) { stillOf(it) } }
        }
        val box = begin(Marked(note, still, view), null)
        if (marking && shown != null) {
            latestPrototypeMark = box.mark
            prototypeSize = IntSize(shown.width, shown.height)
        }
        if (element != null)
            machine.scope.launch { box.element = withTimeoutOrNull(elementTime) { element() } }
    }

    /** Lets what was being written wait. False while it is still spoken. */
    private fun settle(): Boolean {
        val box = open ?: return true
        if (box.dictating) return false
        if (box.draft.text.isNotBlank()) keep(box) else close(box)
        return true
    }

    private fun begin(mark: Marked, changes: WaitingNote?): NoteBox {
        val box = NoteBox(this, mark, changes)
        box.draft = Draft(changes?.note?.text.orEmpty())
        open = box
        return box
    }

    fun change(waiting: WaitingNote) {
        if (unreadable || sending || !settle()) return
        failure = null
        begin(waiting.mark, waiting)
    }

    fun keep(box: NoteBox) {
        val text = box.draft.text.trim()
        val mark = box.markWith(text)
        notes =
            if (box.changes == null) notes + WaitingNote(++lastId, mark)
            else notes.map { if (it.id == box.changes.id) WaitingNote(it.id, mark) else it }
        close(box)
    }

    fun cancel() {
        open?.let(::close)
    }

    private fun close(box: NoteBox) {
        if (open === box) open = null
        box.forget()
    }

    fun remove(waiting: WaitingNote) {
        cancel()
        notes = notes.filter { it.id != waiting.id }
        failure = null
    }

    /** Sends the notes, or that the person takes the proof when there are none. */
    fun send(colors: MarkColors, waitForEnd: Boolean, done: () -> Unit) {
        if (unreadable || sending || open != null) return
        val sent = notes
        failure = null
        sending = true
        machine.scope.launch {
            try {
                failure =
                    if (sent.isEmpty()) deliver(sent, takenMessage(proof.title), waitForEnd)
                    else deliver(sent, colors, waitForEnd)
                if (failure != null) return@launch
                replyKey.clear()
                notes = notes - sent.toSet()
                latestPrototypeMark = null
                prototypeSize = null
                persist()
            } catch (_: IOException) {
                failure = "Could not clear the notes on this device."
                return@launch
            } finally {
                sending = false
            }
            done()
        }
    }

    private suspend fun notesWay(): MessageWay {
        val way = machine.messageWay(session, "notes")
        if (way !is MessageWay.Open || way.agent != null) return way
        val connection = way.connection
        machine.agents.refresh(connection)
        combine(machine.link.state, snapshotFlow { machine.agents.current(connection) }) {
                state,
                result ->
                state !== connection || result != null
            }
            .first { it }
        return machine.messageWay(session, "notes")
    }

    private suspend fun deliver(
        sent: List<WaitingNote>,
        colors: MarkColors,
        waitForEnd: Boolean,
    ): String? {
        val way = notesWay()
        if (way !is MessageWay.Open) return (way as MessageWay.Closed).why
        val pictures =
            way.agent?.images ?: return "Couldn’t check whether pictures are supported. Try again."
        val text = notesMessage(proof.title, sent.map { it.note }, pictures)
        if (text.codePointCount(0, text.length) > ProtocolLimits.MAX_MESSAGE_LENGTH)
            return "The notes are too long for one message. Remove some of them."
        if (!pictures) return deliver(sent, text, waitForEnd)
        if (machine.closing()) return CLOSING
        val files = mutableListOf<Attachment>()
        machine.uploads++
        try {
            for ((index, waiting) in sent.withIndex()) {
                val file = marked(waiting, index + 1, colors) ?: return NOT_DRAWN
                when (val reply = upload(way.connection, "note-${index + 1}.jpg", file)) {
                    is SessionResult.Failure -> return reply.displayMessage()
                    is SessionResult.Success -> files += reply.value
                }
            }
        } finally {
            machine.uploads--
        }
        return deliver(sent, text, waitForEnd, files)
    }

    private suspend fun upload(connection: Connected, name: String, file: ByteArray) =
        machine.actions.upload(connection, name, file.size.toLong(), file::inputStream) {}

    private suspend fun marked(waiting: WaitingNote, number: Int, colors: MarkColors): ByteArray? {
        val note = waiting.note
        val file =
            waiting.mark.still?.await()
                ?: (machine.pictures.read(picture(note.picture ?: ProofPicture.PICTURE))
                        as? PictureRead.Ready)
                    ?.file
                    ?.data
                ?: return null
        return withContext(machine.worker) { markedPicture(file, note.x, note.y, number, colors) }
    }

    private suspend fun deliver(
        sent: List<WaitingNote>,
        text: String,
        waitForEnd: Boolean,
        files: List<Attachment> = emptyList(),
    ): String? {
        return when (
            val way =
                machine.messageWay(session, if (files.isEmpty()) "answer" else "notes", waitForEnd)
        ) {
            is MessageWay.Closed -> way.why
            is MessageWay.Open -> {
                val key = replyKey.key(way.connection, sent.map { it.id to it.note })
                background.save(::persist)
                when (
                    val reply =
                        machine.actions.write(way.connection) {
                            send(session, text, way.delivery, files, key = key)
                        }
                ) {
                    null -> "Not connected to ${machine.name}."
                    is SessionResult.Failure -> reply.displayMessage()
                    is SessionResult.Success -> null
                }
            }
        }
    }
}

/** The reviews of one computer. */
@Stable
internal class ProofBook(private val machine: MachineSessions) {
    private val reviews = mutableMapOf<Pair<String, String>, ProofReview>()

    var shown by mutableStateOf<ProofReview?>(null)
        private set

    private var opening: Job? = null

    fun open(session: String, item: String, proof: ItemContent.Proof) {
        opening?.cancel()
        val key = session to item
        opening =
            machine.scope.launch {
                shown =
                    reviews[key]
                        ?: run {
                            val file = machine.drafts.proofFile(machine.machineId, session, item)
                            val saved =
                                try {
                                    file?.read() ?: ProofDraft()
                                } catch (_: IOException) {
                                    null
                                } catch (_: IllegalArgumentException) {
                                    null
                                } catch (_: NoSuchElementException) {
                                    null
                                }
                            ProofReview(machine, session, item, proof, file, saved).also {
                                if (saved != null) reviews[key] = it
                            }
                        }
            }
    }

    fun close() {
        opening?.cancel()
        shown = null
    }
}
