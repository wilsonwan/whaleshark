package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ChangeKind
import io.github.wilsonwan.whaleshark.protocol.DiffLine
import io.github.wilsonwan.whaleshark.protocol.FileChange
import io.github.wilsonwan.whaleshark.protocol.ForgeDiff
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.Hunk
import io.github.wilsonwan.whaleshark.protocol.LineKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class ReviewLinesTest {
    private fun comment(
        id: Long,
        path: String = "src/checkout.ts",
        line: Long = 8,
        removed: Boolean = false,
        code: String = "  return 0;",
        at: String = "UNSTAGED 0 0",
        text: String = "Use a name for 0.",
    ) = LineComment(id, path, LinePlace(removed, line, code, at), text)

    private fun file(vararg lines: String, start: Long = 1): ReviewedFile {
        val hunk =
            Hunk(
                start,
                start,
                lines.map {
                    val kind =
                        when (it[0]) {
                            '+' -> LineKind.ADDED
                            '-' -> LineKind.REMOVED
                            else -> LineKind.CONTEXT
                        }
                    DiffLine(kind, it.drop(1))
                },
            )
        val path = "src/a.ts"
        val change = FileChange(ChangeKind.MODIFIED, path, null, false, listOf(hunk), 0)
        val entry = GitEntry(GitEntryKind.CHANGED, path, false, unstaged = "modified")
        val diff = ForgeDiff(change, null, 1, 1)
        return reviewed(OpenedChange(entry, listOf(GitSide.UNSTAGED to diff), "now"))
    }

    private fun ReviewedFile.review() = items.filterIsInstance<ReviewLine>()

    private fun inked(line: ReviewLine) =
        line.inked.map { line.shown.substring(it.start, it.end) to it.ink }

    @Test
    fun aRangeUsesOneSideIncludingContextAndRequiresTheWholePassage() {
        val reviewed = file("-old", "+new", "+more", " ", " last", start = 5)
        val rows = reviewed.review()
        val selection = checkNotNull(reviewed.range(rows.last().place, rows.first()))
        val old = comment(1).copy(place = selection.place)
        assertEquals(LinePlace(true, 7, "old\n\nlast", "UNSTAGED 0 4", 5), old.place)
        assertEquals(
            setOf(rows[0].key, rows[3].key, rows[4].key),
            reviewed.selectedRows(selection.place),
        )
        assertEquals(null, reviewed.range(rows[0].place, rows[1]))
        assertEquals(rows[1].place, reviewed.range(rows[1].place, rows[1])?.place)
        assertEquals(null, reviewed.range(rows[0].place.copy(at = "STAGED 0 0"), rows.last()))
        val fromFile = old.copy(id = 2, place = old.place.copy(origin = "file"))
        assertEquals(
            mapOf(rows.last().key to listOf(old)),
            placeComments(listOf(old, fromFile), reviewed.items),
        )
        val changed = file("-old", " other", " last", start = 5)
        assertEquals(
            emptyMap<String, List<LineComment>>(),
            placeComments(listOf(old), changed.items),
        )
    }

    @Test
    fun rangesKeepIndentationAndBlankLinesAndLimitEachLineSeparately() {
        val long = "🛒".repeat(400)
        val range = LinePlace(false, 8, "  first\n\n$long!\n$long!", "8", 5, "file")
        val removed = LinePlace(true, 3, "one\ntwo", "UNSTAGED 0 1", 2)
        val message =
            commentsMessage(
                listOf(
                    comment(1, line = 6, code = "unchanged", text = "Single"),
                    comment(2, text = "Round it.").copy(place = range),
                    comment(3, text = "Keep both.").copy(place = removed),
                )
            )
        assertEquals(
            listOf(
                    "src/checkout.ts, removed lines 2–3\n> one\n> two\n\nKeep both.",
                    "src/checkout.ts, lines 5–8\n>   first\n> \n> $long…\n> $long…\n\nRound it.",
                    "src/checkout.ts, line 6\n> unchanged\n\nSingle",
                )
                .joinToString("\n\n"),
            message,
        )
    }

    @Test
    fun theMessageIsTheSameAsOnTheDesktop() {
        val message =
            commentsMessage(
                listOf(
                    comment(1, line = 12, text = "Round it.\nTo cents."),
                    comment(2, "README.md", 1, code = "", text = "Say more here."),
                    comment(3, line = 7, removed = true, text = "Why is this gone?"),
                    comment(4, "src/z.ts", 2, code = "a".repeat(500), text = "Shorter."),
                )
            )
        assertEquals(
            listOf(
                    "README.md, line 1\nSay more here.",
                    "src/checkout.ts, removed line 7\n> return 0;\n\nWhy is this gone?",
                    "src/checkout.ts, line 12\n> return 0;\n\nRound it.\nTo cents.",
                    "src/z.ts, line 2\n> ${"a".repeat(400)}…\n\nShorter.",
                )
                .joinToString("\n\n"),
            message,
        )
    }

    @Test
    fun aCommentIsAtItsOwnRowOrAtTheSameLineElsewhere() {
        val file = file(" a", "+b", "-b", start = 3)
        assertEquals(listOf(3L, 4L, 4L), file.review().map { it.place.line })
        fun rows(comment: LineComment) = placeComments(listOf(comment), file.items).keys.toList()
        assertEquals(
            listOf("UNSTAGED 0 1"),
            rows(comment(1, line = 4, code = "b", at = "UNSTAGED 0 1")),
        )
        assertEquals(
            listOf("UNSTAGED 0 2"),
            rows(comment(1, line = 4, code = "b", removed = true, at = "STAGED 4 4")),
        )
        assertEquals(emptyList<String>(), rows(comment(1, line = 4, code = "c")))
    }

    @Test
    fun codeIsColouredAndACommentGoesOnOverLines() {
        val lines = file(" /* a", "-return 1; */ x", "+b */ return 'it' // 2").review()
        assertEquals(listOf("/* a" to Ink.COMMENT), inked(lines[0]))
        assertEquals(listOf("return 1; */" to Ink.COMMENT), inked(lines[1]))
        assertEquals(
            listOf(
                "b */" to Ink.COMMENT,
                "return" to Ink.KEYWORD,
                "'it'" to Ink.STRING,
                "// 2" to Ink.COMMENT,
            ),
            inked(lines[2]),
        )
        assertEquals(
            listOf(Inked(6, 8, Ink.NUMBER)),
            CodeColours("a.kt").of("don't 12").first,
        )
        assertEquals(emptyList<Inked>(), CodeColours("README.md").of("return \"a\"").first)
    }

    @Test
    fun aVeryLongLineIsCut() {
        val line = file("+" + "a".repeat(5000)).review().single()
        assertEquals(2000, line.shown.length)
        assertEquals(3000, line.cut)
        assertEquals(5000, line.place.code.length)
    }

    @Test
    fun aChangedLineKnowsWhichOfItsWordsChanged() {
        val lines = file(" let a;", "-return 0;", "+return total;").review()
        assertEquals(
            listOf(emptyList(), listOf("0"), listOf("total")),
            lines.map { line -> line.changed.map { line.shown.substring(it.start, it.end) } },
        )
    }

    @Test
    fun aStampChangesWithTheLinesAndNotWithTheirPlace() {
        val stamp = file(" a", "-b", "+c").stamp
        assertEquals(stamp, file(" a", "-b", "+c", start = 40).stamp)
        assertNotEquals(stamp, file(" a", "+b", "-c").stamp)
        assertNotEquals(stamp, file(" a", "-b", "+d").stamp)
    }
}
