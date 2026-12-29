package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.*
import org.junit.Test

class FileBookTest {
    @Test
    fun quotedFieldsAndTableBounds() {
        for (s in listOf(',', '\t')) {
            val data = "\uFEFF\"a${s}b\"${s}\"a\"\"b\"\r\n\"two\nlines\"${s}\r${s}last\n"
            val table = readTable(data, s)
            assertEquals(
                listOf(listOf("a${s}b", "a\"b"), listOf("two\nlines", ""), listOf("", "last")),
                table.rows,
            )
            assertFalse(table.more)
        }
        val full = "x,".repeat(99) + "x\n" + "y\n".repeat(1999)
        assertFalse(readTable(full, ',').more)
        val tall = readTable(full + "z", ',')
        assertTrue(tall.moreRows)
        assertEquals(2000, tall.rows.size)
        val wide = readTable("x,".repeat(100) + "\"a\nb\"\nlast", ',')
        assertTrue(wide.more)
        assertFalse(wide.moreRows)
        assertEquals(100, wide.rows.first().size)
        assertEquals(listOf("last"), wide.rows.last())
    }

    @Test
    fun markedAndRestoredLinesOverrideTheSavedView() {
        assertEquals(true, FileBook("note.md", 2, true).raw)
        assertEquals(true, FileBook("note.md", 2).raw)
        assertNull(FileBook("note.md").raw)
    }

    @Test
    fun markdownCanSpanPagesWithinTheReaderLimit() {
        val long = FileBook("long.md")
        val first = ProtocolLimits.MAX_FILE_PAGE_BYTES.toLong()
        val size = first + 6
        long.accept(page("a".repeat(first.toInt()), next = first).copy(size = size), 0, false)
        assertEquals(FileView.Markdown, long.view())
        long.accept(page("\n# End", first).copy(size = size), first, false)
        assertTrue(long.contents.endsWith("# End"))
        for (path in listOf("note.md", "map.svg", "a.txt")) {
            val book = FileBook(path)
            book.accept(page("large"), 0, false)
            assertNull(book.view())
        }
    }

    @Test
    fun anHtmlFileIsAPageUpToTheReaderLimit() {
        val limit = 4L * 1024 * 1024
        for ((path, size, view) in
            listOf(
                Triple("a.html", limit, FileView.Html),
                Triple("b/A.HTM", 1L, FileView.Html),
                Triple("a.html", limit + 1, null),
                Triple("a.html", 0L, null),
                Triple("a.xhtml", 1L, null),
            )) {
            val book = FileBook(path)
            book.accept(page("<p>").copy(size = size), 0, false)
            assertEquals(path, view, book.view())
        }
    }

    @Test
    fun onlyAFileWithEveryPageIsWhole() {
        val book = FileBook("a.html")
        book.accept(page("one", next = 3), 0, false)
        assertFalse(book.whole)
        assertEquals(emptyList<String>(), book.fullLines(0))
        book.accept(page("\r\ntwo\nthree", 3), 3, false)
        assertTrue(book.whole)
        assertEquals(listOf("two", "three"), book.fullLines(1))
        val left = FileBook("a.html")
        left.accept(page("one", next = 3), 0, false)
        left.accept(page("two", 3, version = "new"), 3, false)
        assertTrue(left.changed)
        assertFalse(left.whole)
        val held = 4 * 1024 * 1024
        val clipped = FileBook("a.txt")
        clipped.accept(page("a".repeat(held + 1)), 0, false)
        assertFalse(clipped.whole)
    }

    private fun page(text: String, start: Long = 0, next: Long? = null, version: String = "v") =
        FilePage(version, 5242880, start, next, FileContent(ContentKind.TEXT, text))

    @Test
    fun onlyFinishedMarkdownHasAQuoteWithItsOwnLines() {
        val book = FileBook("docs/Walk.MD")
        book.accept(page("one", next = 3), 0, false)
        assertFalse(book.quotable)
        book.accept(page("two", 3), 3, false)
        assertTrue(book.quotable)
        val other = FileBook("Walk.txt")
        other.accept(page("one"), 0, false)
        assertFalse(other.quotable)
        fun line(n: Int) = buildAnnotatedString {
            pushStringAnnotation("line", n.toString())
            append("same")
            pop()
        }
        assertEquals("docs/Walk.MD:3", fileSource(book.path, listOf(line(3))))
        assertEquals("docs/Walk.MD:3-5", fileSource(book.path, listOf(line(3), line(5))))
        book.accept(page("another", version = "new"), 0, true)
        assertFalse(book.quotable)
    }

    @Test
    fun shortPagesAndEmptyFinalPage() {
        val b = FileBook("x")
        assertTrue(b.accept(page("a\r", 0, 2), 0, false))
        assertTrue(b.accept(page("\n\nb🐋", 5, 12), 2, false))
        assertTrue(b.accept(page("c\n", 12, 14), 12, false))
        assertTrue(b.accept(page("", 14), 14, false))
        assertEquals(3, b.lines)
        assertEquals(listOf("a", "", "b🐋c"), List(3, b::line))
        assertNull(b.next)
        assertFalse(b.accept(page("no", 18), 14, false))
        assertFalse(b.accept(page("no", 13), 14, false))
        val empty = FileBook("empty")
        empty.accept(page(""), 0, false)
        assertEquals(0, empty.lines)
        assertEquals(1, empty.revision)
    }

    @Test
    fun lineIndexAndDisplayCountOriginalCodePoints() {
        val b = FileBook("x")
        val exact = "🐋".repeat(5000)
        b.accept(page("a\n".repeat(100000) + exact + "\n" + exact + "🐋"), 0, false)
        assertEquals(100002, b.lines)
        assertEquals(exact, b.line(100000))
        assertEquals("$exact… 1 more characters", b.line(100001))
        val long = FileBook("x")
        val part = "a".repeat(1048576)
        long.accept(page(part, next = 1048576), 0, false)
        long.accept(page(part, 1048576), 1048576, false)
        assertEquals("a".repeat(5000) + "… 2092152 more characters", long.line(0))
    }

    @Test
    fun clipOnlyAtWholeCharactersAndOnlyWhenMoreRemains() {
        val mb = 1048576L
        for (extra in listOf("", "!", "🐋")) {
            val b = FileBook("x", 2, true)
            val data = "a".repeat(mb.toInt())
            repeat(3) { b.accept(page(data, it * mb, (it + 1) * mb), it * mb, false) }
            b.accept(page(data.dropLast(2), 3 * mb, 4 * mb - 2), 3 * mb, false)
            assertFalse(b.clipped)
            b.accept(page(if (extra == "🐋") extra else "ab$extra", 4 * mb - 2), 4 * mb - 2, false)
            assertEquals(extra != "", b.clipped)
            assertEquals(b.clipped, b.beyond)
            assertNull(b.next)
            assertTrue(
                b.line(0)
                    .endsWith(
                        if (extra == "🐋") "4189302 more characters" else "4189304 more characters"
                    )
            )
        }
        val b = FileBook("x")
        repeat(4) { b.accept(page("x".repeat(mb.toInt()), it * mb, (it + 1) * mb), it * mb, false) }
        assertNull(b.next)
        assertTrue(b.clipped)
    }

    @Test
    fun nonTextEvenLaterClearsAndStops() {
        for (kind in listOf(ContentKind.NOT_UTF8, ContentKind.BINARY)) {
            val b = FileBook("x")
            b.accept(page("a", next = 1), 0, false)
            b.accept(FilePage("v", 3, 1, 2, FileContent(kind)), 1, false)
            assertEquals(0, b.lines)
            assertNull(b.next)
            assertEquals(kind, b.kind)
        }
        for (ext in "png jpg jpeg gif webp avif ico bmp tif tiff heic svg".split(" ")) {
            assertTrue(
                fileNotice(ContentKind.BINARY, "a." + ext.uppercase())
                    .contains("Images are not shown in this version.")
            )
        }
        assertEquals("Binary file", fileNotice(ContentKind.BINARY, "no"))
        assertTrue(fileNotice(ContentKind.NOT_UTF8, "x.jpg").contains("not UTF-8"))
    }

    @Test
    fun unchangedAndChangedNeverMixVersions() {
        val b = FileBook("x")
        b.accept(page("first", next = 5), 0, false)
        val unchanged = FilePage("v", 10, 0, null, FileContent(ContentKind.UNCHANGED))
        assertFalse(b.accept(unchanged, 0, false))
        assertFalse(b.accept(unchanged.copy(start = 1), 0, true))
        assertFalse(b.accept(page("first"), 0, true))
        assertTrue(b.accept(unchanged, 0, true))
        assertEquals(5L, b.next)
        b.accept(page("new", 5, 8, "v2"), 5, false)
        assertTrue(b.changed)
        assertNull(b.next)
        assertEquals("first", b.line(0))
    }

    @Test
    fun labelsAndHighlightsUseOriginalUnits() {
        val style = SpanStyle(fontWeight = FontWeight.Bold)
        for (cut in Cut.entries) {
            val line = SearchLine(1, "🐋\u202e\nxy", cut, 4, 1)
            val shown = snippet(line, style)
            assertTrue(shown.text.contains("U+202E"))
            assertTrue(shown.text.contains("U+000A"))
            assertEquals(cut in listOf(Cut.BOTH, Cut.START), shown.text.startsWith("…"))
            assertEquals(cut in listOf(Cut.BOTH, Cut.END), shown.text.endsWith("…"))
            val span = shown.spanStyles.single()
            assertEquals("x", shown.text.substring(span.start, span.end))
            assertTrue(
                snippet(line.copy(text = "", column = 0, length = null), style).spanStyles.none {
                    it.end > it.start
                }
            )
        }
    }

    @Test
    fun messagesAndInputBoundaries() {
        val full = "🐋".repeat(1000)
        assertEquals(full, searchInput("", full + "!"))
        assertEquals("old", searchInput("old", "a\u0000"))
        for (end in "\r\n") assertEquals("a", searchInput("", "a${end}b"))
        val folder = FileListing("", emptyList(), true, 4, false, 1, Ignored.UNKNOWN)
        assertEquals(
            listOf(
                "Ignored files could not be marked.",
                "Showing 0 of 4 or more entries. Search to find others.",
                "Names skipped because they are not UTF-8: 1",
            ),
            folder.notes(),
        )
        assertEquals(1, folder.copy(truncated = false, ignored = Ignored.NONE).notes().size)
        assertEquals(emptyList<String>(), FileSearch(emptyList(), true, 0).summary())
        assertEquals("12 KB", fileSize(12288))
    }

    @Test
    fun onlyCarriageReturnsBeforeLineFeedsAreRemoved() {
        val book = FileBook("x")
        book.accept(page("ab\r", next = 3), 0, false)
        assertEquals("ab\r", book.line(0))
        book.accept(page("\ncd\r", 3), 3, false)
        assertEquals("ab", book.line(0))
        assertEquals("cd\r", book.line(1))
    }
}
