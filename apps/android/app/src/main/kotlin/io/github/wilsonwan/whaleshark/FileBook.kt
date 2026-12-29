package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

internal const val HELD_BYTES = 4 * 1024 * 1024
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

internal class FileBook(val path: String, val target: Long? = null, val mark: Boolean = false) {
    private val text = StringBuilder()
    private val starts = mutableListOf<IntArray>()
    private var breaks = 0
    private var bytes = 0
    var version: String? = null
        private set

    var size by mutableLongStateOf(0L)
        private set

    var next by mutableStateOf<Long?>(null)
        private set

    var changed by mutableStateOf(false)
        private set

    var clipped by mutableStateOf(false)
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

    val contents: CharSequence
        get() = text

    var raw by mutableStateOf<Boolean?>(if (target != null) true else null)
    var jump by mutableStateOf(target)
    val beyond
        get() = mark && clipped && (target ?: 0) > lines

    val colours = FileColours(this)

    private fun start(index: Int) =
        if (index == 0) 0 else starts[(index - 1) / 4096][(index - 1) % 4096]

    private fun end(index: Int): Int {
        if (index >= breaks) return text.length
        val to = start(index + 1) - 1
        return if (to > start(index) && text[to - 1] == '\r') to - 1 else to
    }

    /** The full lines from [first] on. The last one that is here can still be a part of a line. */
    fun fullLines(first: Int): List<String> {
        val known = if (next == null) lines else breaks
        return (first until known).map { text.substring(start(it), end(it)) }
    }

    fun line(index: Int): String {
        val from = start(index)
        val to = end(index)
        val shown = text.substring(from, minOf(from + 2 * DRAWN_CHARACTERS, to)).drawnPart()
        if (from + shown.length == to) return shown
        return "$shown… ${text.codePointCount(from+shown.length,to)} more characters"
    }

    fun accept(page: FilePage, offset: Long, checking: Boolean): Boolean {
        if (version != null && version != page.version) {
            changed = true
            next = null
            return true
        }
        if (page.content.kind == ContentKind.UNCHANGED) return checking && page.start == 0L
        if (checking || page.start - offset !in 0L..3L) return false
        version = page.version
        size = page.size
        kind = page.content.kind
        val part = page.content.text
        if (part == null) {
            text.clear()
            text.trimToSize()
            starts.clear()
            breaks = 0
            lines = 0
            next = null
            return true
        }
        val data = part.encodeToByteArray()
        var end = minOf(data.size, HELD_BYTES - bytes)
        while (end > 0 && end < data.size && data[end].toInt() and 0xc0 == 0x80) end--
        bytes += end
        clipped = end < data.size || (bytes == HELD_BYTES && page.next != null)
        next = if (clipped) null else page.next
        whole = !clipped && next == null
        val previous = text.length
        text.append(if (end == data.size) part else data.decodeToString(0, end))
        for (i in previous until text.length) if (text[i] == '\n') {
            if (breaks % 4096 == 0) starts.add(IntArray(4096))
            starts[breaks / 4096][breaks % 4096] = i + 1
            breaks++
        }
        lines = breaks + if (text.isNotEmpty() && text.last() != '\n') 1 else 0
        revision++
        return true
    }
}
