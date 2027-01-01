package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.forge.rows
import io.github.wilsonwan.whaleshark.protocol.ForgeDiff
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.LineKind

/** One row under the heading of a file. The [key] is its own among those of the file. */
internal sealed interface ReviewItem {
    val key: String
}

internal data class SideName(val side: GitSide) : ReviewItem {
    override val key = "name $side"
}

/** A side without lines to show, and why the server left them out, if it did. */
internal data class NoLines(val side: GitSide, val hidden: String?) : ReviewItem {
    override val key = "none $side"
}

/** [cut] counts the characters at the end of the line that are not shown. */
internal class ReviewLine(
    val kind: LineKind,
    val place: LinePlace,
    val old: Long?,
    val new: Long?,
    val shown: String,
    val cut: Int,
    val inked: List<Inked>,
    val changed: List<Span>,
) : ReviewItem {
    override val key
        get() = place.at
}

/** What the review shows of one file, as it was when it was read. */
internal class ReviewedFile(
    val change: OpenedChange,
    val items: List<ReviewItem>,
    /** Null when Git counts no lines in the file, such as in a binary one. */
    val count: LineCounts?,
    /** Null when the file cannot be marked as seen. */
    val stamp: String?,
) {
    val lines = items.count { it is ReviewLine }

    fun selectedRows(place: LinePlace): Set<String> {
        val rows = items.filterIsInstance<ReviewLine>()
        val last = place.rowIn(rows) ?: return emptySet()
        if (place.startLine == null) return setOf(last.key)
        return rows
            .filter {
                it.hunk == last.hunk &&
                    it.number(place.removed)?.let { n -> n in place.first..place.line } == true
            }
            .map { it.key }
            .toSet()
    }

    val digits =
        items.maxOfOrNull { (it as? ReviewLine)?.place?.line ?: 0 }?.toString()?.length ?: 1
}

private const val LONGEST_LINE = 2000

private fun counted(diffs: List<ForgeDiff>): LineCounts? {
    val counts = diffs.map { it.count() ?: return null }
    return LineCounts(counts.sumOf { it.added }, counts.sumOf { it.removed })
}

/** Slow for a long diff, so it belongs off the main thread. */
internal fun reviewed(change: OpenedChange): ReviewedFile {
    val colours = CodeColours(change.entry.path)
    val items = buildList {
        for ((side, diff) in change.sides) {
            if (change.sides.size > 1) add(SideName(side))
            val before = size
            for ((index, hunk) in diff.diff.hunks.orEmpty().withIndex()) {
                var oldComment = false
                var newComment = false
                val changed = changedWords(hunk.lines)
                val rows = diff.diff.copy(hunks = listOf(hunk)).rows(emptyList())
                for ((row, found) in rows.withIndex()) {
                    val text = found.line.text
                    val kind = found.line.kind
                    val removed = kind == LineKind.REMOVED
                    val shown = text.take(LONGEST_LINE)
                    val (inked, open) = colours.of(shown, if (removed) oldComment else newComment)
                    if (kind != LineKind.ADDED) oldComment = open
                    if (!removed) newComment = open
                    val known = hunk.oldStart != 0L || hunk.newStart != 0L
                    val line =
                        if (known) checkNotNull(if (removed) found.old else found.new) else 0L
                    val place = LinePlace(removed, line, text, "$side $index $row")
                    add(
                        ReviewLine(
                            kind,
                            place,
                            found.old,
                            found.new,
                            shown,
                            text.length - shown.length,
                            inked,
                            changed[row],
                        )
                    )
                }
            }
            if (size == before) add(NoLines(side, diff.hidden))
        }
    }
    return ReviewedFile(
        change,
        items,
        counted(change.sides.map { it.second }),
        seenStamp(change.sides),
    )
}

private val ReviewLine.hunk
    get() = key.substringBeforeLast(' ')

private fun ReviewLine.number(removed: Boolean) = if (removed) old else new

internal fun ReviewedFile.range(anchor: LinePlace, end: ReviewLine): ReviewSelection? {
    if (anchor.origin != null || anchor.line < 1 || end.place.line < 1) return null
    val removed = anchor.removed || end.place.removed
    val lines = items.filterIsInstance<ReviewLine>().filter { it.hunk == end.hunk }
    val first = lines.firstOrNull { it.place == anchor }?.number(removed) ?: return null
    val last = end.number(removed) ?: return null
    val from = minOf(first, last)
    val to = maxOf(first, last)
    val selected = lines.filter { it.number(removed)?.let { n -> n in from..to } == true }
    if (from < 1 || selected.size.toLong() != to - from + 1) return null
    val place =
        LinePlace(
            removed,
            to,
            selected.joinToString("\n") { it.place.code },
            selected.last().key,
            from.takeIf { it < to },
        )
    return ReviewSelection(change.entry.path, place, false)
}

private fun LinePlace.matches(lines: List<ReviewLine>, last: ReviewLine): Boolean {
    if (startLine == null) return copy(at = last.key) == last.place
    if (last.number(removed) != line || at.substringBefore(' ') != last.key.substringBefore(' '))
        return false
    val passage = lines.filter {
        it.hunk == last.hunk && it.number(removed)?.let { n -> n in first..line } == true
    }
    return passage.size.toLong() == line - first + 1 &&
        passage.joinToString("\n") { it.place.code } == code
}

private fun LinePlace.rowIn(lines: List<ReviewLine>): ReviewLine? {
    if (origin != null) return null
    var found: ReviewLine? = null
    for (row in lines) {
        if (!matches(lines, row)) continue
        found = row
        if (row.key == at) break
    }
    return found
}

internal fun placeComments(
    comments: List<LineComment>,
    items: List<ReviewItem>,
): Map<String, List<LineComment>> {
    if (comments.isEmpty()) return emptyMap()
    val lines = items.filterIsInstance<ReviewLine>()
    val placed = mutableMapOf<String, MutableList<LineComment>>()
    for (comment in comments) {
        val last = comment.place.rowIn(lines) ?: continue
        placed.getOrPut(last.key) { mutableListOf() }.add(comment)
    }
    return placed
}
