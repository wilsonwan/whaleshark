package io.github.wilsonwan.whaleshark.protocol

import java.util.Locale

data class ToolOutputText(val text: String, val hidden: Int)

private fun String.afterEscape(start: Int): Int {
    var i = start
    val esc = this[i++] == '\u001b'
    if (esc && i == length) return i
    val code = if (esc) this[i++] else this[start]
    val csi = if (esc) code == '[' else code == '\u009b'
    if (if (esc) code in "]PX^_" else code in "\u0090\u0098\u009d\u009e\u009f") {
        while (i < length) {
            when (this[i++]) {
                '\u0007',
                '\u009c' -> break
                '\u001b' -> if (getOrNull(i) == '\\') return i + 1
            }
        }
        return i
    }
    if (!csi) i--
    val last = if (csi) '?' else '/'
    while (i < length && this[i] in ' '..last) i++
    return (i + 1).coerceAtMost(length)
}

fun toolOutputText(raw: String, limit: Int = Int.MAX_VALUE): ToolOutputText {
    require(limit > 0)
    val lines = ArrayDeque<String>()
    var hidden = 0
    var overwritten = ""
    val line = StringBuilder()
    val boundaries = if ('\b' in raw) IntArray(raw.length) else null
    val graphemes = boundaries?.let {
        java.text.BreakIterator.getCharacterInstance(Locale.ROOT).apply { setText(raw) }
    }
    var written = 0
    fun finish() {
        if (lines.size == limit) {
            lines.removeFirst()
            hidden++
        }
        lines.add(if (line.isEmpty()) overwritten else line.toString())
        line.clear()
        written = 0
        overwritten = ""
    }
    var i = 0
    while (i < raw.length) {
        when (val c = raw[i++]) {
            '\u001b',
            '\u009b',
            '\u0090',
            '\u0098',
            '\u009d',
            '\u009e',
            '\u009f' -> i = raw.afterEscape(i - 1)
            '\n' -> finish()
            '\r' ->
                if (raw.getOrNull(i) != '\n' && line.isNotEmpty()) {
                    overwritten = line.toString()
                    line.clear()
                    written = 0
                }
            '\b' -> if (written > 0) line.setLength(checkNotNull(boundaries)[--written])
            else ->
                if (c == '\t' || !c.isISOControl()) {
                    if (boundaries == null) line.append(c)
                    else {
                        boundaries[written++] = line.length
                        val start = i - 1
                        i = checkNotNull(graphemes).following(start)
                        line.append(raw, start, i)
                    }
                }
        }
    }
    if (line.isNotEmpty() || overwritten.isNotEmpty()) finish()
    return ToolOutputText(lines.joinToString("\n"), hidden)
}
