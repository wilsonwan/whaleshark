package io.github.wilsonwan.whaleshark

import android.app.Application
import android.graphics.Bitmap
import android.os.Bundle
import android.os.SharedMemory
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.VisualEnd
import io.github.wilsonwan.whaleshark.protocol.VisualError
import io.github.wilsonwan.whaleshark.protocol.VisualSeen
import java.io.ByteArrayOutputStream
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class)
class VisualOrderTest {
    private val html = ByteArray(ProtocolLimits.MAX_PAGE_HTML_BYTES) { it.toByte() }
    private val order = VisualOrder(html, 360, 400, true, 130)

    private fun picture(
        width: Int = 360,
        height: Int = 300,
        format: Bitmap.CompressFormat = Bitmap.CompressFormat.JPEG,
    ) =
        ByteArrayOutputStream()
            .also { createBitmap(width, height).compress(format, 80, it) }
            .toByteArray()

    private fun answer(
        picture: ByteArray? = null,
        errors: List<VisualError> = emptyList(),
        change: Bundle.() -> Unit = {},
    ) =
        readSeen(
            VisualSeen(false, errors, 2, VisualEnd.Drawn(900, 700, picture)).bundle().apply(change),
            order,
        )

    @Test
    fun theProcessIsToldThePageAndItsSizeAndNothingOfWhoseItIs() {
        val bundle = order.bundle()
        assertEquals(
            setOf("html", "width", "pictureHeight", "dark", "textZoom"),
            bundle.keySet(),
        )
        val read = readOrder(bundle)
        assertArrayEquals(html, read.html)
        assertEquals(listOf(360, 400, 130), listOf(read.width, read.pictureHeight, read.textZoom))
        assertTrue(read.dark)
    }

    @Test
    fun aPageAndAPictureAreHandedOverAsMemoryAndNotInTheMessage() {
        val seen = VisualSeen(true, emptyList(), 0, VisualEnd.Drawn(300, 360, picture()))
        for ((bundle, key) in listOf(order.bundle() to "html", seen.bundle() to "picture")) {
            assertNotNull(bundle.getParcelable(key, SharedMemory::class.java))
        }
    }

    @Test
    fun anAnswerKeepsItsMeasuresErrorsAndPicture() {
        val errors = listOf(VisualError("first", 7), VisualError("second", 1))
        val picture = picture()
        val seen = answer(picture, errors)!!
        val end = seen.end as VisualEnd.Drawn
        assertEquals(900 to 700, end.height to end.contentWidth)
        assertArrayEquals(picture, end.picture)
        assertEquals(errors to 2, seen.errors to seen.moreErrors)
        assertTrue(seen.dark)
        for (fault in VisualEnd.Fault.entries) assertEquals(
            fault,
            readSeen(VisualSeen(true, emptyList(), 0, fault).bundle(), order)!!.end,
        )
    }

    @Test
    fun aPictureOfAnotherSizeOrTypeIsRefused() {
        assertNotNull(answer(picture(height = 400)))
        assertNull(answer(picture(height = 401)))
        assertNull(answer(picture(width = 361)))
        assertNull(answer(picture(format = Bitmap.CompressFormat.PNG)))
        assertNull(answer("no picture".encodeToByteArray()))
        assertNull(answer(picture() + ByteArray(ProtocolLimits.MAX_PICTURE_BYTES)))
    }

    @Test
    fun whatIsOutOfRangeOrOfAnotherKindIsRefused() {
        val changes =
            listOf<Bundle.() -> Unit>(
                { clear() },
                { putInt("height", 1_000_001) },
                { putInt("contentWidth", -1) },
                { putInt("moreErrors", -1) },
                { putString("fault", "drawn") },
                { putIntArray("lines", intArrayOf(1)) },
                {
                    putStringArray("errors", Array(6) { "e" })
                    putIntArray("lines", IntArray(6))
                },
                {
                    putStringArray("errors", arrayOf("e".repeat(601)))
                    putIntArray("lines", IntArray(1))
                },
            )
        assertNotNull(answer())
        assertNull((answer { putString("picture", "text") }!!.end as VisualEnd.Drawn).picture)
        changes.forEachIndexed { index, change ->
            assertNull("change $index", answer(change = change))
        }
    }

    @Test
    fun aLongErrorIsCutBeforeItIsSent() {
        val seen = answer(errors = listOf(VisualError("e".repeat(5_000_000), 1)))
        assertEquals(600, seen!!.errors.single().text.length)
    }
}
