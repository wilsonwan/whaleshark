package io.github.wilsonwan.whaleshark

import java.io.IOException
import java.io.InputStream
import java.util.Collections
import java.util.IdentityHashMap

internal const val MAX_TRACE = 32_000
internal const val MAX_CLOSING_MESSAGE = 500

// The most of each part together stay below MAX_TRACE:
// 12 causes of 720 characters, each with 6 frames of 300 and two lines that say what is left out.
private const val MAX_CAUSES = 12
private const val FEWEST_FRAMES = 6
private const val MAX_FRAME = 300
private const val MAX_TYPE = 200

/** More frames than this never fit. */
private const val MOST_FRAMES = 3000
private const val MAX_ANR_BYTES = 4 * 1024 * 1024
private const val INDENT = "    "

/** A first line that always stays, and [count] lines under it that may be left out. */
private class Stack(
    val head: String,
    val count: Int,
    val end: String? = null,
    val line: (Int) -> String,
) {
    fun text(most: Int) = buildList {
        add(head)
        if (count <= most) for (index in 0 until count) add(line(index).take(MAX_FRAME))
        else {
            val last = most / 3
            for (index in 0 until most - last) add(line(index).take(MAX_FRAME))
            add("$INDENT… ${count - most} left out …")
            for (index in count - last until count) add(line(index).take(MAX_FRAME))
        }
        if (end != null) add(end)
    }
        .joinToString("\n")
}

private fun List<Stack>.text(): String {
    fun text(most: Int) = joinToString("\n") { it.text(most) }
    var many = maxOf { it.count }.coerceIn(FEWEST_FRAMES, MOST_FRAMES)
    val whole = text(many)
    if (whole.length <= MAX_TRACE) return whole
    var few = FEWEST_FRAMES
    while (many - few > 1) {
        val middle = (few + many) / 2
        if (text(middle).length <= MAX_TRACE) few = middle else many = middle
    }
    return text(few)
}

/** Without half a character at the end. */
internal fun String.cut(most: Int): String {
    if (length <= most) return this
    return take(if (this[most - 1].isHighSurrogate()) most - 1 else most) + "…"
}

private fun Throwable.causes(): List<Throwable> {
    val met = Collections.newSetFromMap(IdentityHashMap<Throwable, Boolean>())
    return generateSequence(this) { it.cause }.takeWhile(met::add).toList()
}

/** How many frames at the end [this] has in common with the exception [around] it. */
private fun Array<StackTraceElement>.shared(around: Array<StackTraceElement>): Int {
    var same = 0
    while (
        same < size && same < around.size && this[size - 1 - same] == around[around.size - 1 - same]
    ) same++
    return same.coerceAtMost((size - FEWEST_FRAMES).coerceAtLeast(0))
}

/** The exception and its causes, at most [MAX_TRACE] characters. */
internal fun Throwable.closingTrace(): String {
    val stacks = mutableListOf<Stack>()
    var around = emptyArray<StackTraceElement>()
    val causes = causes()
    val left = causes.size - MAX_CAUSES
    for ((index, cause) in causes.withIndex()) {
        val half = MAX_CAUSES / 2
        if (left > 0 && index in half until half + left) continue
        val frames = cause.stackTrace
        val shared = frames.shared(around)
        around = frames
        val message = cause.localizedMessage?.let { ": " + it.cut(MAX_CLOSING_MESSAGE) }.orEmpty()
        val before =
            when {
                index == 0 -> ""
                left > 0 && index == half + left -> "… $left causes left out …\nCaused by: "
                else -> "Caused by: "
            }
        stacks +=
            Stack(
                before + cause.javaClass.name.cut(MAX_TYPE) + message,
                frames.size - shared,
                if (shared > 0) "$INDENT… $shared more, as above" else null,
            ) {
                "${INDENT}at ${frames[it]}"
            }
    }
    return stacks.text()
}

/**
 * What the threads that Android wrote down say of the main one, at most [MAX_TRACE] characters.
 * Null when that cannot be read or found.
 */
internal fun mainThread(stream: InputStream): String? {
    val lines =
        try {
            stream
                .use { it.readNBytes(MAX_ANR_BYTES) }
                .decodeToString()
                .lineSequence()
                .dropWhile { !it.startsWith("\"main\" ") }
                .takeWhile { it.isNotBlank() }
                .toList()
        } catch (_: IOException) {
            return null
        }
    if (lines.isEmpty()) return null
    return listOf(Stack(lines.first().cut(MAX_FRAME), lines.size - 1) { lines[it + 1] }).text()
}
