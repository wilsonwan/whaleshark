package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** How much of a file is read by itself, and how much of it is copied, quoted and drawn. */
internal const val HELD_BYTES = 4 * 1024 * 1024
private const val MOST_LINES = 1_500_000

/** How much of one file the phone holds when all of it is asked for. */
private val mostBytes = minOf(64L * 1024 * 1024, Runtime.getRuntime().maxMemory() / 4).toInt()
private const val DRAWN_CHARACTERS = 5000

internal fun String.prefixPoints(max: Int): String =
    if (length <= max || codePointCount(0, length) <= max) this
    else substring(0, offsetByCodePoints(0, max))

/** What the app draws of a line. */
internal fun String.drawnPart() = prefixPoints(DRAWN_CHARACTERS)

internal fun fileSize(size: Long): String =
    when {
        size < 1024 -> "$size B"
        size < 1024 * 1024 -> "${size/1024} KB"
        else -> "${size/(1024*1024)} MB"
    }

internal fun fileNotice(kind: ContentKind, path: String): String {
    if (kind == ContentKind.NOT_UTF8)
        return "This file is not UTF-8 text, so its lines are not shown."
    val image =
        path.substringAfterLast('.', "").lowercase() in
            setOf(
                "png",
                "jpg",
                "jpeg",
                "gif",
                "webp",
                "avif",
                "ico",
                "bmp",
                "tif",
                "tiff",
                "heic",
                "svg",
            )
    return if (image) "Binary file. Images are not shown in this version." else "Binary file"
}

/** Where the text of an open file comes from, for what shows it. */
internal interface FileReading {
    val machine: MachineSessions
    val loading: Boolean
    val failure: SessionResult.Failure?
    val visible: Boolean

    fun nextPage()

    fun reload()
}

/** How it is with what comes after the beginning of a large file. */
internal enum class Rest {
    UNTOUCHED,
    LOADING,
    STOPPED,
    FAILED,
    LOADED,
    /** No more fits on the phone. */
    FULL,
    NOT_TEXT,
}

internal class FileBook(
    val path: String,
    val target: Long? = null,
    val mark: Boolean = false,
    private val most: Int = mostBytes,
) {
    private val pieces = FilePieces()

    /** The size of the beginning in `pieces` and in the file, once more than that is here. */
    private var beginning: Pair<Int, Long>? = null

    var version: String? = null
        private set

    var size by mutableLongStateOf(0L)
        private set

    /** Where the next page of the beginning starts, or null when there is none. */
    var next by mutableStateOf<Long?>(null)
        private set

    /** Up to where the file is here, in bytes. */
    var held by mutableLongStateOf(0L)
        private set

    var changed by mutableStateOf(false)
        private set

    /** Whether the file is larger than what is read by itself, also when the rest is loaded. */
    var clipped by mutableStateOf(false)
        private set

    var rest by mutableStateOf(Rest.UNTOUCHED)
        private set

    /** That every page of the text is here. */
    var whole by mutableStateOf(false)
        private set

    var kind by mutableStateOf(ContentKind.TEXT)
        private set

    var lines by mutableIntStateOf(0)
        private set

    var revision by mutableIntStateOf(0)
        private set

    val fitsInMemory
        get() = size <= HELD_BYTES

    /** How much is here once everything is loaded that fits. */
    val reach
        get() = minOf(size, most.toLong())

    val canLoad
        get() =
            !fitsInMemory &&
                kind == ContentKind.TEXT &&
                version != null &&
                !changed &&
                (rest == Rest.UNTOUCHED || rest == Rest.STOPPED || rest == Rest.FAILED)

    /** The text of the beginning. */
    val contents: CharSequence
        get() = pieces.text(0, beginning?.first ?: pieces.size)

    var raw by mutableStateOf<Boolean?>(if (target != null) true else null)
    var jump by mutableStateOf(target)
    val beyond
        get() = mark && clipped && (target ?: 0) > lines

    val colours = FileColours(this)

    /** The full lines from [first] on. The last one that is here can still be a part of a line. */
    fun fullLines(first: Int): List<String> {
        val known = if (next == null) lines else pieces.breaks
        return (first until known).map { pieces.text(pieces.start(it), pieces.end(it)) }
    }

    fun passage(first: Long, last: Long): LinePlace? {
        val start = minOf(first, last)
        val end = maxOf(first, last)
        if (!whole || changed || clipped || start < 1 || end > lines) return null
        val code =
            (start.toInt() - 1 until end.toInt()).joinToString("\n") {
                pieces.text(pieces.start(it), pieces.end(it))
            }
        return LinePlace(false, end, code, end.toString(), start.takeIf { it < end }, "file")
    }

    fun line(index: Int): String {
        val from = pieces.start(index)
        val to = pieces.end(index)
        val end = pieces.after(DRAWN_CHARACTERS, from, to)
        val shown = pieces.text(from, end)
        return if (end == to) shown else "$shown… ${pieces.points(end, to)} more characters"
    }

    private fun change(): Boolean {
        changed = true
        next = null
        stop()
        return true
    }

    fun accept(page: FilePage, offset: Long, checking: Boolean): Boolean {
        if (version != null && version != page.version) return change()
        if (page.content.kind == ContentKind.UNCHANGED) return checking && page.start == 0L
        if (checking || page.start - offset !in 0L..3L) return false
        version = page.version
        size = page.size
        kind = page.content.kind
        val part = page.content.text
        if (part == null) {
            pieces.cut(0)
            lines = 0
            next = null
            rest = Rest.UNTOUCHED
            return true
        }
        val piece = FilePiece(part)
        val added = pieces.add(piece, HELD_BYTES - pieces.size)
        held = page.start + added
        clipped = added < piece.bytes.size || (pieces.size == HELD_BYTES && page.next != null)
        next = if (clipped) null else page.next
        whole = !clipped && next == null
        if (clipped && pieces.breaks >= MOST_LINES) rest = Rest.FULL
        lines = pieces.lines
        revision++
        return true
    }

    /** Adds the page at [offset], where the text ends, beyond the beginning of a large file. */
    fun extend(page: FilePage, offset: Long, piece: FilePiece?): Boolean {
        if (version != page.version) return change()
        if (page.content.kind == ContentKind.UNCHANGED || offset != held || page.start != offset)
            return false
        if (piece == null) {
            rest = Rest.NOT_TEXT
            return true
        }
        if (page.next != null && page.next != offset + piece.bytes.size) return false
        if (beginning == null) beginning = pieces.size to held
        val added = pieces.add(piece, most - pieces.size, MOST_LINES)
        held += added
        val isWhole = added == piece.bytes.size
        when {
            isWhole && page.next == null -> rest = Rest.LOADED
            !isWhole || pieces.size >= most || pieces.breaks >= MOST_LINES -> rest = Rest.FULL
            added == 0 -> return false
        }
        lines = pieces.lines
        revision++
        return true
    }

    fun startLoading() {
        rest = Rest.LOADING
        if (beyond) jump = target
    }

    fun fail() {
        if (rest == Rest.LOADING) rest = Rest.FAILED
    }

    /** Ends the loading. What is here stays. */
    fun stop() {
        if (rest == Rest.LOADING || rest == Rest.FAILED) rest = Rest.STOPPED
    }

    /** The person went to another line, so the one that was asked for is only marked. */
    fun scrolled() {
        if (rest == Rest.LOADING) jump = null
    }

    /** Lets go of everything beyond the beginning of a large file. */
    fun release() {
        val (length, end) = beginning ?: return
        beginning = null
        pieces.cut(length)
        held = end
        rest = Rest.UNTOUCHED
        jump = 1
        lines = pieces.lines
        revision++
    }
}
