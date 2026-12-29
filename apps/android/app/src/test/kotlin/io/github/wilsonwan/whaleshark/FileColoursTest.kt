package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.snapshots.Snapshot
import io.github.wilsonwan.whaleshark.protocol.*
import kotlin.time.Duration.Companion.seconds
import kotlin.time.measureTime
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FileColoursTest {
    private fun FileBook.add(text: String, start: Long = 0, next: Long? = null, size: Long = 40) {
        val page = FilePage("v", size, start, next, FileContent(ContentKind.TEXT, text))
        assertTrue(accept(page, start, false))
        Snapshot.sendApplyNotifications()
    }

    private fun inks(book: FileBook) =
        book.colours.lines.mapIndexed { index, inked ->
            inked.map { book.line(index).substring(it.start, it.end) to it.ink }
        }

    private fun TestScope.follow(book: FileBook) {
        val worker = StandardTestDispatcher(testScheduler)
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            book.colours.follow(worker)
        }
        runCurrent()
    }

    @Test
    fun aCommentGoesOnOverLinesAndPages() = runTest {
        val book = FileBook("a.kt")
        book.add("val a = 1 /* one\r\ntwo\nth", next = 24)
        follow(book)
        val first =
            listOf(
                listOf("val" to Ink.KEYWORD, "1" to Ink.NUMBER, "/* one" to Ink.COMMENT),
                listOf("two" to Ink.COMMENT),
            )
        assertEquals(first, inks(book))
        book.add("ree */ val b\nval c", 24)
        assertEquals(first, inks(book))
        runCurrent()
        assertEquals(
            first +
                listOf(
                    listOf("three */" to Ink.COMMENT, "val" to Ink.KEYWORD),
                    listOf("val" to Ink.KEYWORD),
                ),
            inks(book),
        )
    }

    @Test
    fun onlyWhatIsDrawnOfALongLineHasColoursButItsCommentStillEnds() = runTest {
        val book = FileBook("a.js")
        book.add("/* " + "x".repeat(6000) + " */ let\nlet a")
        follow(book)
        assertEquals(listOf(Inked(0, 5000, Ink.COMMENT)), book.colours.lines[0])
        assertEquals(listOf(Inked(0, 3, Ink.KEYWORD)), book.colours.lines[1])
    }

    @Test
    fun aLargeFileHasNoColours() = runTest {
        val limit = 1024L * 1024
        val full = FileBook("a.kt")
        full.add("val a\n".repeat(20_000), size = limit)
        follow(full)
        assertFalse(full.colours.tooLarge)
        assertEquals(20_000, full.colours.lines.size)
        for ((lines, size) in listOf(20_001 to limit, 20_000 to limit + 1)) {
            val book = FileBook("a.kt")
            book.add("val a\n".repeat(20_000), next = 120_000, size = size)
            follow(book)
            book.add("val a\n".repeat(lines - 20_000) + "", 120_000, size = size)
            runCurrent()
            assertTrue(book.colours.tooLarge)
            assertEquals(emptyList<List<Inked>>(), book.colours.lines)
        }
    }

    @Test
    fun anUnknownKindStaysPlainWithoutAWord() = runTest {
        val book = FileBook("a.words")
        book.add("val a = 1", size = 2 * 1024 * 1024)
        follow(book)
        assertEquals(emptyList<List<Inked>>(), book.colours.lines)
        assertFalse(book.colours.tooLarge)
    }

    @Test
    fun aLineOfApostrophesTakesNoLongerThanAnother() {
        val code = CodeColours("a.kt")
        assertEquals(
            listOf(Inked(4, 7, Ink.STRING), Inked(8, 11, Ink.KEYWORD)),
            code.of("a = 'b' val 'c").first,
        )
        assertTrue(measureTime { code.of("'\\".repeat(500_000)) } < 10.seconds)
    }
}
