package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.protocol.MediaPage
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class MediaFileTest {
    @Test
    fun failedSaveDiscardsThePartialDocument() = runTest {
        val parts = MediaParts(MediaPage("a", 2, byteArrayOf(1))) { _, _ -> null }
        var deleted = false
        assertFalse(parts.saveDocument({ ByteArrayOutputStream() }, { deleted = true }))
        assertTrue(deleted)
    }

    @Test
    fun soundAndVideoNames() {
        assertTrue(isMediaName("music/TAKE.WAV"))
        assertTrue(isMediaName("clip.webm"))
        assertTrue(isMediaName("old.avi"))
        assertFalse(isMediaName("clip.webm.txt"))
    }

    @Test
    fun seeksPastFourGiBAndReusesOnlyTheCurrentPage() = runTest {
        val size = 5_000_000_000L
        val requests = mutableListOf<Pair<Long, Int>>()
        val parts =
            MediaParts(MediaPage("a", size, byteArrayOf(1))) { at, length ->
                requests.add(at to length)
                MediaPage("a", size, ByteArray(length) { it.toByte() })
            }
        val out = ByteArray(3)
        assertEquals(2, parts.copy(size - 2, out, 1, 2))
        assertArrayEquals(byteArrayOf(0, 0, 1), out)
        assertEquals(1, parts.copy(size - 1, out, 0, 2))
        assertEquals(-1, parts.copy(size, out, 0, 2))
        assertEquals(2, parts.copy(10, out, 0, 2))
        assertEquals(listOf(size - 2 to 2, 10L to MEDIA_PAGE_BYTES), requests)
    }

    @Test
    fun savesInPartsAndStopsOnChange() = runTest {
        val size = MEDIA_PAGE_BYTES + 1L
        var version = "a"
        val parts =
            MediaParts(MediaPage("a", size, byteArrayOf())) { _, length ->
                assertTrue(length <= MEDIA_PAGE_BYTES)
                MediaPage(version, size, ByteArray(length) { 7 })
            }
        val out = ByteArrayOutputStream()
        parts.save(out)
        assertEquals(size, out.size().toLong())
        version = "b"
        assertTrue(runCatching { parts.save(out) }.exceptionOrNull() is IOException)
        assertEquals(size, out.size().toLong())
    }
}
