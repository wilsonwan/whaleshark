package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal data class LinePlace(
    /** Whether the [line] counts in the file as it was before. */
    val removed: Boolean,
    val line: Long,
    val code: String,
    /** The row it was written at, which only tells equal lines apart. */
    val at: String,
    val startLine: Long? = null,
    val origin: String? = null,
) {
    val first
        get() = startLine ?: line

    val name: String
        get() {
            val numbers =
                when {
                    startLine != null -> "lines $startLine–$line"
                    line > 0 -> "line $line"
                    else -> "line"
                }
            return if (removed) "removed $numbers" else numbers
        }
}

internal data class LineComment(
    val id: Long,
    val path: String,
    val place: LinePlace,
    val text: String,
)

/** The comment being written. [changes] is the waiting one that it takes the place of. */
@Stable
internal class OpenComment(val path: String, val place: LinePlace, val changes: LineComment?) {
    var text by mutableStateOf(changes?.text.orEmpty())
    var box: CommentBox? = null
}

private const val LONGEST_QUOTE = 400

private fun String.prefixCodePoints(count: Int) =
    if (codePointCount(0, length) <= count) this
    else substring(0, offsetByCodePoints(0, count)) + "…"

internal fun commentsMessage(comments: List<LineComment>) =
    comments.sortedWith(compareBy({ it.path }, { it.place.first })).joinToString("\n\n") { comment
        ->
        val place = comment.place
        val lines =
            if (place.startLine != null) place.code.split('\n')
            else listOfNotNull(place.code.trim().takeIf { it.isNotEmpty() })
        val quote = lines.joinToString("") { "> ${it.prefixCodePoints(LONGEST_QUOTE)}\n" }
        "${comment.path}, ${place.name}\n$quote${if (quote.isEmpty()) "" else "\n"}${comment.text}"
    }

internal data class ReviewSelection(
    val path: String,
    val place: LinePlace,
    val choosingEnd: Boolean,
)

/** The comments on the lines of a session's changes, until they are sent. */
@Stable
internal class ReviewComments(
    private val machine: MachineSessions,
    private val session: String,
    before: WrittenComment?,
) {
    private val kept = machine.comments
    private val replyKey by lazy { ReviewReply(kept.pending(machine.machineId, session)) }

    val waiting
        get() = kept.on(machine.machineId, session)

    val unsaved
        get() = kept.unsaved(machine.machineId, session)

    fun retrySave() {
        persist(waiting)
    }

    var open by
        mutableStateOf(
            before?.run {
                val changed = changes?.let { (id, text) -> LineComment(id, path, place, text) }
                OpenComment(path, place, changed).also { it.text = text }
            }
        )
        private set

    var selection by mutableStateOf<ReviewSelection?>(null)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    fun clearSelection() {
        selection = null
        problem = null
    }

    fun hold(path: String, place: LinePlace) = afterWriting {
        keepWritten()
        problem = null
        selection = ReviewSelection(path, place, true)
    }

    fun choose(path: String, place: LinePlace, range: (LinePlace) -> ReviewSelection?) {
        val anchor = selection
        if (anchor == null || !anchor.choosingEnd) {
            start(path, place)
            return
        }
        val result = if (anchor.path == path) range(anchor.place) else null
        if (result == null) {
            problem = "Choose lines on one side of the same hunk, section and file, without gaps."
            return
        }
        selection = result
        problem = null
    }

    fun quote(path: String, place: LinePlace, done: () -> Unit) {
        val numbers = place.startLine?.let { "$it-${place.line}" } ?: place.line.toString()
        val source = if (place.line > 0) "$path:$numbers" else path
        transfer(Excerpt(ExcerptKind.CITED, source, place.code)) {
            clearSelection()
            if (open?.text.isNullOrBlank()) cancel()
            done()
        }
    }

    private var removedIndex = 0

    /** What was removed last and can still come back. */
    var removed by mutableStateOf<LineComment?>(null)
        private set

    var saving by mutableStateOf(false)
        private set

    val busy
        get() = saving || sending

    var sending by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    val written
        get() = open?.run { WrittenComment(path, place, text, changes?.let { it.id to it.text }) }

    fun box(written: OpenComment) =
        written.box
            ?: CommentBox(
                    machine,
                    written.text,
                    { open === written && !busy },
                    {
                        val row =
                            machine.link.directory.snapshot.value.session(session)?.data
                                as? EntityData.Session
                        row?.takeIf { machine.selected.value == session && it.archivedAt == null }
                            ?.let { DictationPlace(it.project, it.agent) }
                    },
                ) {
                    written.text = it
                }
                .also { written.box = it }

    private fun afterWriting(action: () -> Unit) {
        val box = open?.box
        if (box != null) box.finish(action) else action()
    }

    /** Opens the field at [place]. What was being written elsewhere waits. */
    fun start(path: String, place: LinePlace) = afterWriting {
        keepWritten()
        clearSelection()
        open = OpenComment(path, place, null)
    }

    fun edit(comment: LineComment) = afterWriting {
        keepWritten()
        clearSelection()
        open = OpenComment(comment.path, comment.place, comment)
    }

    fun cancel() {
        open?.box?.cancel()
        open = null
    }

    /** Lets what was written wait. A comment that was emptied is removed. */
    fun save() = afterWriting(::keepWritten)

    private fun keepWritten() {
        val written = open ?: return
        open = null
        val text = written.text.trim()
        val before = written.changes
        when {
            text.isEmpty() -> before?.let(::remove)
            before == null -> {
                val id = (waiting.maxOfOrNull { it.id } ?: 0) + 1
                keep(waiting + LineComment(id, written.path, written.place, text))
            }
            else -> keep(waiting.map { if (it.id == before.id) it.copy(text = text) else it })
        }
    }

    fun remove(comment: LineComment) {
        cancel()
        replyKey.clear()
        removedIndex = waiting.indexOfFirst { it.id == comment.id }
        keep(waiting.filter { it.id != comment.id })
        removed = comment
    }

    fun undo() {
        val comment = removed ?: return
        keep(waiting.toMutableList().apply { add(removedIndex.coerceIn(0, size), comment) })
    }

    fun forgetRemoved() {
        removed = null
    }

    private fun keep(comments: List<LineComment>) {
        removed = null
        failure = null
        persist(comments)
    }

    private fun persist(comments: List<LineComment>) =
        kept.keep(
            machine.machineId,
            session,
            comments,
            replyKey.pendingKey(commentsMessage(comments)),
        )

    /**
     * Puts all that wait into the message box, for a person who wants to write more around them.
     */
    fun addToMessage(done: () -> Unit): Job? {
        if (busy || open != null) return null
        val comments = waiting
        if (comments.isEmpty()) return null
        val source = if (comments.size == 1) "1 comment" else "${comments.size} comments"
        val excerpt = Excerpt(ExcerptKind.COMMENTS, source, commentsMessage(comments))
        return transfer(excerpt) {
            keep(waiting.filter { it !in comments })
            done()
        }
    }

    private fun transfer(excerpt: Excerpt, done: () -> Unit): Job? {
        if (busy) return null
        val key = DraftKey(machine.machineId, session)
        val draft = machine.drafts[key]
        if (draft.withExcerpts(draft.excerpts + excerpt).overfull) {
            failure = "This is too long for one message. Remove some lines or shorten the draft."
            return null
        }
        saving = true
        return machine.scope.launch {
            try {
                failure = machine.drafts.saveExcerpt(key, excerpt)
                if (failure == null) done()
            } finally {
                saving = false
            }
        }
    }

    /** Sends all that wait as one message, the way the message box would send it now. */
    fun send(waitForEnd: Boolean, done: () -> Unit) = afterWriting {
        keepWritten()
        sendWaiting(waitForEnd, done)
    }

    private fun sendWaiting(waitForEnd: Boolean, done: () -> Unit) {
        val comments = waiting
        if (busy || comments.isEmpty()) return
        val text = commentsMessage(comments)
        val way = machine.messageWay(session, "comments", waitForEnd)
        failure =
            when {
                way is MessageWay.Closed -> way.why
                text.codePointCount(0, text.length) > ProtocolLimits.MAX_MESSAGE_LENGTH ->
                    "The comments are too long for one message. Remove some of them."
                else -> null
            }
        if (failure != null || way !is MessageWay.Open) return
        sending = true
        machine.scope.launch {
            val result =
                try {
                    val key = replyKey.key(way.connection, text)
                    if (key != null) {
                        kept.keep(machine.machineId, session, comments, key)?.join()
                        if (unsaved) return@launch
                    }
                    machine.actions.write(way.connection) {
                        send(session, text, way.delivery, key = key)
                    }
                } finally {
                    sending = false
                }
            when (result) {
                null -> failure = "Not connected to ${machine.name}."
                is SessionResult.Failure -> failure = result.displayMessage()
                is SessionResult.Success -> {
                    replyKey.clear()
                    keep(waiting.filter { it !in comments })
                    done()
                }
            }
        }
    }
}
