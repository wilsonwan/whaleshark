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
) {
    val name
        get() = "${if (removed) "removed " else ""}line $line"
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

/** What the agent gets: each comment with its file, its line and what stands on that line. */
internal fun commentsMessage(comments: List<LineComment>) =
    comments.sortedWith(compareBy({ it.path }, { it.place.line })).joinToString("\n\n") { comment ->
        val code = comment.place.code.trim().prefixCodePoints(LONGEST_QUOTE)
        val quote = if (code.isEmpty()) "" else "> $code\n\n"
        "${comment.path}, ${comment.place.name}\n$quote${comment.text}"
    }

/**
 * The comments by the row where each stands: its own row while its line is still there, and
 * otherwise the last one with the same line. One whose line is gone stands nowhere.
 */
internal fun placeComments(
    comments: List<LineComment>,
    items: List<ReviewItem>,
): Map<String, List<LineComment>> {
    if (comments.isEmpty()) return emptyMap()
    val rows = mutableMapOf<LineComment, String>()
    for (item in items) {
        val place = (item as? ReviewLine)?.place ?: continue
        for (comment in comments) {
            val same = comment.place.copy(at = place.at) == place
            if (same && rows[comment] != comment.place.at) rows[comment] = place.at
        }
    }
    return comments.filter { it in rows }.groupBy { rows.getValue(it) }
}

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
        open = OpenComment(path, place, null)
    }

    fun edit(comment: LineComment) = afterWriting {
        keepWritten()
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
        val key = DraftKey(machine.machineId, session)
        val source = if (comments.size == 1) "1 comment" else "${comments.size} comments"
        val excerpt = Excerpt(ExcerptKind.COMMENTS, source, commentsMessage(comments))
        saving = true
        return machine.scope.launch {
            try {
                failure = machine.drafts.saveExcerpt(key, excerpt)
                if (failure == null) {
                    keep(waiting.filter { it !in comments })
                    done()
                }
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
