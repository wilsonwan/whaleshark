package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DiffLine
import io.github.wilsonwan.whaleshark.protocol.LineKind

/** From the character at [start] to the one before [end]. */
internal data class Span(val start: Int, val end: Int)

internal class ChangedWords(val old: List<Span>, val new: List<Span>)

/** Longer lines are compared by their start and their end alone. */
private const val MOST_COMPARED = 120
private const val LONGEST_LINE = 2000
/** The part of the longer line that both must share before single words are worth showing. */
private const val LEAST_SHARED = 0.3
private const val OPERATORS = "-=<>!&|+*/%^~?:"
private const val JOINER = 0x200D
private val skinTones = 0x1F3FB..0x1F3FF
private val numbers =
    setOf(CharCategory.DECIMAL_DIGIT_NUMBER, CharCategory.LETTER_NUMBER, CharCategory.OTHER_NUMBER)
private val characterMarks =
    setOf(
        CharCategory.NON_SPACING_MARK,
        CharCategory.ENCLOSING_MARK,
        CharCategory.COMBINING_SPACING_MARK,
    )

private enum class PieceKind {
    WORD,
    BLANK,
    OPERATOR,
    OTHER,
}

private class WordPiece(var text: String, val start: Int, val kind: PieceKind) {
    val end
        get() = start + text.length
}

private fun category(point: Int) = CharCategory.valueOf(Character.getType(point))

private fun kindOf(point: Int) =
    when {
        point == ' '.code || point == '\t'.code -> PieceKind.BLANK
        point == '_'.code || Character.isLetter(point) -> PieceKind.WORD
        category(point).let { it in numbers || it in characterMarks } -> PieceKind.WORD
        point.toChar() in OPERATORS && point < 128 -> PieceKind.OPERATOR
        else -> PieceKind.OTHER
    }

/** Marks, joiners and skin tones belong to the character before them. */
private fun joins(point: Int) =
    point == JOINER || point in skinTones || category(point) in characterMarks

private fun pieces(line: String): List<WordPiece> {
    val found = mutableListOf<WordPiece>()
    var start = 0
    var joined = false
    while (start < line.length) {
        val point = line.codePointAt(start)
        val end = start + Character.charCount(point)
        val text = line.substring(start, end)
        val kind = kindOf(point)
        val last = found.lastOrNull()
        val same = last != null && kind != PieceKind.OTHER && kind == last.kind
        if (last != null && (joined || joins(point) || same)) last.text += text
        else found += WordPiece(text, start, kind)
        joined = point == JOINER
        start = end
    }
    return found
}

/** The pieces of the longest run of pieces that both lists share, in order. */
private fun matched(old: List<WordPiece>, new: List<WordPiece>): Set<WordPiece> {
    if (old.size > MOST_COMPARED || new.size > MOST_COMPARED) return emptySet()
    val lengths = Array(old.size + 1) { IntArray(new.size + 1) }
    for (a in old.indices.reversed()) for (b in new.indices.reversed()) lengths[a][b] =
        if (old[a].text == new[b].text) lengths[a + 1][b + 1] + 1
        else maxOf(lengths[a + 1][b], lengths[a][b + 1])
    val kept = mutableSetOf<WordPiece>()
    var a = 0
    var b = 0
    while (a < old.size && b < new.size) {
        if (old[a].text == new[b].text) {
            kept += old[a++]
            kept += new[b++]
        } else if (lengths[a + 1][b] >= lengths[a][b + 1]) a++ else b++
    }
    return kept
}

/** The pieces that are not [kept], as spans. Those with only blanks between them are one. */
private fun spans(all: List<WordPiece>, kept: Set<WordPiece>): List<Span> {
    val spans = mutableListOf<Span>()
    var blanksOnly = false
    for (piece in all) {
        if (piece in kept) {
            blanksOnly = blanksOnly && piece.kind == PieceKind.BLANK
            continue
        }
        if (blanksOnly) spans += Span(spans.removeAt(spans.lastIndex).start, piece.end)
        else spans += Span(piece.start, piece.end)
        blanksOnly = true
    }
    return spans
}

private fun inked(pieces: List<WordPiece>) = pieces.sumOf {
    if (it.kind == PieceKind.BLANK) 0 else it.text.length
}

/**
 * What changed between a removed line and the added one in its place. Null when the lines share too
 * little, or are too long, for single words to say anything. The desktop app does the same, and
 * `changed-words-cases.json` there holds both to it.
 */
internal fun changedWords(oldLine: String, newLine: String): ChangedWords? {
    if (oldLine == newLine || maxOf(oldLine.length, newLine.length) > LONGEST_LINE) return null
    val old = pieces(oldLine)
    val new = pieces(newLine)
    val shorter = minOf(old.size, new.size)
    var head = 0
    while (head < shorter && old[head].text == new[head].text) head++
    var tail = 0
    while (
        tail < shorter - head && old[old.lastIndex - tail].text == new[new.lastIndex - tail].text
    ) tail++
    val between = matched(old.subList(head, old.size - tail), new.subList(head, new.size - tail))
    fun kept(all: List<WordPiece>) = (all.take(head) + all.takeLast(tail)).toSet() + between
    val oldKept = kept(old)
    val shared = inked(old.filter { it in oldKept })
    if (shared == 0 || shared < maxOf(inked(old), inked(new)) * LEAST_SHARED) return null
    return ChangedWords(spans(old, oldKept), spans(new, kept(new)))
}

/**
 * The changed words of each line of a hunk. A removed line is compared with the one in its place.
 */
internal fun changedWords(lines: List<DiffLine>): List<List<Span>> {
    val found = MutableList(lines.size) { emptyList<Span>() }
    var at = 0
    while (at < lines.size) {
        val removed = at
        while (lines.getOrNull(at)?.kind == LineKind.REMOVED) at++
        val added = at
        while (lines.getOrNull(at)?.kind == LineKind.ADDED) at++
        for (index in 0 until minOf(added - removed, at - added)) {
            val words =
                changedWords(lines[removed + index].text, lines[added + index].text) ?: continue
            found[removed + index] = words.old
            found[added + index] = words.new
        }
        if (at == removed) at++
    }
    return found
}
