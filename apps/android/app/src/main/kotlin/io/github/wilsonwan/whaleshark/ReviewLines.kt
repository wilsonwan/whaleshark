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
                    val line = checkNotNull(if (removed) found.old else found.new)
                    val place = LinePlace(removed, line, text, "$side $index $row")
                    add(
                        ReviewLine(
                            kind,
                            place,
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
