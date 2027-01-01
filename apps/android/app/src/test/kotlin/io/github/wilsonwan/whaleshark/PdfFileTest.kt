package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.protocol.MediaPage
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class PdfFileTest {
    @Test
    fun pdfNamesAreSeparateFromPlaybackAndTheUploadRouteKeepsItsId() {
        assertTrue(isPdfName("a.PdF"))
        assertFalse(isPdfName("a.pdf.txt"))
        assertFalse(isMediaName("a.PDF"))
        val file = PdfUpload("id", "chapter 1 (draft).pdf", 100)
        assertTrue(isPdfUpload(file.route))
        assertEquals(file, PdfUpload.of(file.route))
    }

    private val bytes = "%PDF-1.7\n".encodeToByteArray()

    private fun small() = PdfReading { _, _, _ ->
        SessionResult.Success(MediaPage("one", bytes.size.toLong(), bytes))
    }

    @Test
    fun scrollingRequestsOnlyVisiblePagesAndOneOnEitherSide() = runTest {
        val reader = small()
        reader.start(null)
        val messages = mutableListOf<String>()
        reader.post = { messages.add(it) }
        reader.receive("pages:500")
        reader.receive("visible:1:2")
        reader.go(0)
        reader.go(2)
        reader.receive("visible:251:252")
        assertEquals(251, reader.page)
        reader.receive("visible:500:500")
        reader.go(501)
        reader.go(499)
        assertEquals(500, reader.page)
        assertEquals(500, reader.total)
        assertEquals(
            listOf("draw:1:3:1", "go:2", "draw:250:253:251", "draw:499:500:500", "go:499"),
            messages,
        )
    }

    @Test
    fun failedUnlockAndReopeningNeedANewPasswordAndSaveKeepsTheOriginal() = runTest {
        repeat(2) {
            val reader = small()
            reader.start("one")
            var attempts = 0
            reader.post = { if (it.startsWith("unlock:")) attempts++ }
            reader.receive("password")
            assertEquals(false, reader.passwordRetry)
            reader.unlock("first")
            assertNull(reader.passwordRetry)
            reader.receive("wrong")
            assertEquals(true, reader.passwordRetry)
            reader.unlock("second")
            assertEquals(2, attempts)
            reader.receive("broken")
            assertEquals(PdfProblem.BROKEN, reader.problem)
            val out = ByteArrayOutputStream()
            reader.parts!!.save(out)
            assertArrayEquals(bytes, out.toByteArray())
        }
    }

    @Test
    fun readsAreBoundedAndPinnedEvenWhenSaving() = runTest {
        val size = 3L * MEDIA_PAGE_BYTES
        val calls = mutableListOf<Triple<Long, Int, String?>>()
        var version = "one"
        val reader = PdfReading { at, length, known ->
            calls.add(Triple(at, length, known))
            SessionResult.Success(MediaPage(version, size, ByteArray(length)))
        }
        reader.start(null)
        reader.receive("range:123:262145")
        reader.receive("range:123:24")
        assertEquals(listOf(Triple(0L, 65536, null), Triple(123L, 24, "one")), calls)
        version = "two"
        val out = ByteArrayOutputStream()
        assertTrue(runCatching { reader.parts!!.save(out) }.exceptionOrNull() is IOException)
        assertEquals(0, out.size())
        assertEquals(PdfProblem.CHANGED, reader.problem)
    }

    @Test
    fun aClosedReadCannotReachThePageAndAChangedFileIsDistinctFromAFailedRead() = runTest {
        val pending = CompletableDeferred<SessionResult<MediaPage>>()
        val reader = PdfReading { _, _, _ -> pending.await() }
        val opening = launch { reader.start(null) }
        testScheduler.runCurrent()
        opening.cancelAndJoin()
        pending.complete(SessionResult.Success(MediaPage("one", bytes.size.toLong(), bytes)))
        assertNull(reader.parts)
        val changed = small()
        changed.start("two")
        assertEquals(PdfProblem.CHANGED, changed.problem)
        val failed = PdfReading { _, _, _ -> SessionResult.Failure("Missing") }
        failed.start(null)
        assertEquals(PdfProblem.READ, failed.problem)
    }
}
