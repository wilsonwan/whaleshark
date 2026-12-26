package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*

private const val HELD_BYTES = 4 * 1024 * 1024
private const val DRAWN_CHARACTERS = 5000

internal fun String.prefixPoints(max: Int): String =
    if (length <= max || codePointCount(0, length) <= max) this
    else substring(0, offsetByCodePoints(0, max))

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

    private fun start(index: Int) =
        if (index == 0) 0 else starts[(index - 1) / 4096][(index - 1) % 4096]

    fun line(index: Int): String {
        val from = start(index)
        var to = if (index < breaks) start(index + 1) - 1 else text.length
        if (index < breaks && to > from && text[to - 1] == '\r') to--
        val shown =
            text
                .substring(from, minOf(from + 2 * DRAWN_CHARACTERS, to))
                .prefixPoints(DRAWN_CHARACTERS)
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
