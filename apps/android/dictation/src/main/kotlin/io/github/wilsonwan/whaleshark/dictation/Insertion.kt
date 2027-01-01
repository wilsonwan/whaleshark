package io.github.wilsonwan.whaleshark.dictation

private val controls = Regex("""\p{Cc}""")
private val leading = Regex("""^[\p{P}\p{Z}\t-\r\uFEFF]""")

private fun between(before: String, after: String) =
    if (
        before.isEmpty() ||
            before.last().isWhitespace() ||
            before.last() == '\uFEFF' ||
            after.isEmpty() ||
            leading.containsMatchIn(after)
    )
        ""
    else " "

private fun String.insidePair(at: Int) =
    at in 1 until length && Character.isSurrogatePair(this[at - 1], this[at])

private fun String.letter(at: Int) =
    getOrNull(at)?.let {
        it.isLetterOrDigit() || it.category == CharCategory.NON_SPACING_MARK
    } == true

/** Tracks the ranges a recording still owns in an editable field. */
class Insertion(original: String, start: Int, end: Int) {
    private data class Spoken(
        val from: Int,
        val to: Int,
        val piece: Long? = null,
        val restore: String = "",
        val split: Boolean = false,
    )

    private var text = original
    private var anchor = start
    private var caret = end
    private var ranges = mutableListOf<Spoken>()
    var next = 0L
        private set

    var wroteWords = false
        private set

    /** The range replaced by the last edit, in the preceding text. */
    var left = 0
        private set

    var right = 0
        private set

    data class Edit(val text: String, val caret: Int, val end: Int = caret)

    fun select(start: Int, end: Int) {
        anchor = start
        caret = end
    }

    fun edit(value: String, cursor: Int? = null) {
        if (text == value) return
        val delta = value.length - text.length
        val limit = if (cursor == null) text.length else minOf(cursor, cursor - delta)
        var from = 0
        var to = text.length
        while (from < limit && from < to && text[from] == value.getOrNull(from)) from++
        while (to > from && to + delta > from && text[to - 1] == value[to + delta - 1]) to--
        while (from < to && from < to + delta && text[from] == value[from]) from++
        replace(from, to, value.substring(from, to + delta), typed = true)
    }

    private fun replace(from: Int, to: Int, value: String, typed: Boolean = false) {
        left = from
        right = to
        val delta = value.length - (to - from)
        fun moved(at: Int) =
            when {
                at < from -> at
                at >= to -> at + delta
                else -> minOf(at, from + value.length)
            }
        select(moved(anchor), moved(caret))
        val before = text
        text = text.replaceRange(from, to, value)
        var first = from
        var last = to
        if (typed) {
            if (text.letter(from) || before.letter(from)) while (before.letter(first - 1)) first--
            if (text.letter(from + value.length - 1) || before.letter(to - 1))
                while (before.letter(last)) last++
        }
        val kept = mutableListOf<Spoken>()
        for (range in ranges) {
            when {
                range.to <= first -> kept.add(range)
                range.from >= last ->
                    kept.add(range.copy(from = range.from + delta, to = range.to + delta))
                else -> {
                    if (range.from < first) kept.add(Spoken(range.from, first, split = true))
                    if (range.to > last)
                        kept.add(Spoken(last + delta, range.to + delta, split = true))
                }
            }
        }
        ranges = kept
    }

    private fun displaced(from: Int, to: Int): String {
        var restore = text.substring(from, to)
        for (range in ranges.asReversed()) {
            if (range.to <= from || range.from >= to) continue
            val saved = if (range.from >= from && range.to <= to) range.restore else ""
            restore =
                restore.replaceRange(
                    maxOf(0, range.from - from),
                    minOf(restore.length, range.to - from),
                    saved,
                )
        }
        return restore
    }

    fun insert(text: String): Edit = write(next++, text, null)

    fun reviseAll(text: String): Edit? {
        val pieces = ranges.filter { it.piece != null }
        if (
            pieces.isEmpty() ||
                pieces.size.toLong() != next ||
                pieces.withIndex().any { (i, p) ->
                    p.piece != i.toLong() || i > 0 && pieces[i - 1].to != p.from
                }
        )
            return null
        val from = pieces.first().from
        val to = pieces.last().to
        return write(0L, text, Spoken(from, to, restore = displaced(from, to)))
    }

    fun revise(piece: Long, text: String): Edit? {
        val old = ranges.find { it.piece == piece } ?: return null
        return write(piece, text, old)
    }

    private fun write(piece: Long, spoken: String, old: Spoken?): Edit {
        val words = spoken.replace(controls, " ")
        wroteWords = words.isNotBlank()
        if (!wroteWords) {
            left = caret
            right = caret
            return Edit(text, anchor, caret)
        }
        val from = old?.from ?: minOf(anchor, caret).let { if (text.insidePair(it)) it + 1 else it }
        val to =
            old?.to
                ?: maxOf(anchor, caret).let { if (text.insidePair(it)) maxOf(from, it - 1) else it }
        val body = between(text.substring(0, from), words) + words
        val suffix = if (old != null) "" else between(body, text.substring(to))
        val restore = old?.restore ?: displaced(from, to)
        replace(from, to, body + suffix)
        val end = from + body.length
        if (old == null) select(end, end)
        ranges.add(Spoken(from, end, piece.takeIf { old == null }, restore))
        if (suffix.isNotEmpty()) ranges.add(Spoken(end, end + suffix.length))
        ranges.sortBy { it.from }
        return Edit(text, anchor, caret)
    }

    fun cancel(): Edit {
        val last = ranges.lastOrNull()?.to ?: caret
        while (ranges.isNotEmpty()) {
            var range = ranges.removeAt(ranges.lastIndex)
            while (ranges.lastOrNull()?.to == range.from) {
                val previous = ranges.removeAt(ranges.lastIndex)
                range =
                    range.copy(
                        from = previous.from,
                        restore = previous.restore + range.restore,
                        split = range.split || previous.split,
                    )
            }
            val restore =
                if (
                    range.restore.isEmpty() &&
                        range.split &&
                        text.substring(range.from, range.to).any { it.isWhitespace() }
                )
                    between(text.substring(0, range.from), text.substring(range.to))
                else range.restore
            replace(range.from, range.to, restore)
        }
        right = last
        return Edit(text, anchor, caret)
    }
}
