package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import java.nio.ByteBuffer
import java.util.zip.CRC32
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PictureDecodingTest {
    private val room = PictureRoom(100, 100)

    /** A PNG that says it is [width] by [height] pixels and holds none. */
    private fun claims(width: Int, height: Int): ByteArray {
        fun chunk(type: String, data: ByteArray): ByteArray {
            val body = type.encodeToByteArray() + data
            val sum = CRC32().apply { update(body) }.value.toInt()
            return ByteBuffer.allocate(8 + body.size)
                .putInt(data.size)
                .put(body)
                .putInt(sum)
                .array()
        }
        val header =
            ByteBuffer.allocate(13)
                .putInt(width)
                .putInt(height)
                .put(byteArrayOf(8, 6, 0, 0, 0))
                .array()
        return testPng(1, 1).copyOf(8) + chunk("IHDR", header) + chunk("IDAT", ByteArray(0))
    }

    @Test
    fun aPictureIsReadAtTheSizeItIsShown() {
        val decoded = checkNotNull(decodePicture(testPng(1000, 500), room))
        assertEquals(IntSize(1000, 500), decoded.size)
        assertTrue("${decoded.bitmap.width}", decoded.bitmap.width in 100..200)
        assertNotNull(decodePicture(testPng(3, 3), room))
    }

    @Test
    fun aBrokenCutOrTooLargePictureIsNone() {
        val whole = testPng(300, 300)
        assertNull(decodePicture(ByteArray(0), room))
        assertNull(decodePicture("just words".encodeToByteArray(), room))
        assertNull(decodePicture(whole.copyOf(whole.size / 2), room))
        assertNull(decodePicture(claims(60_000, 60_000), room))
    }

    @Test
    fun theSampleKeepsEnoughPixelsAndNeverTooMany() {
        assertEquals(1, sampleFor(IntSize(50, 50), room))
        assertEquals(4, sampleFor(IntSize(400, 200), room))
        assertEquals(2, sampleFor(IntSize(400, 200), room.copy(fill = true)))
        for (size in listOf(IntSize(12_000, 9_000), IntSize(1, 30_000_000))) {
            val sample = sampleFor(size, fullRoom)
            assertTrue((size.width / sample).toLong() * (size.height / sample) <= 8_000_000)
        }
    }

    @Test
    fun aPlaceKeepsTheShapeAndNeverMakesThePictureLarger() {
        val most = DpSize(300.dp, 200.dp)
        assertEquals(DpSize(300.dp, 150.dp), fitted(IntSize(1200, 600), most))
        assertEquals(DpSize(100.dp, 60.dp), fitted(IntSize(100, 60), most))
        assertEquals(DpSize(touchTarget, touchTarget), fitted(IntSize(16, 16), most))
    }

    @Test
    fun zoomKeepsThePointUnderTheFingersAndThePictureInView() {
        val zoom = PictureZoom()
        zoom.room = Size(100f, 200f)
        zoom.fitted = Size(100f, 100f)
        zoom.change(Offset(100f, 100f), Offset.Zero, 2f)
        assertEquals(2f, zoom.scale)
        assertEquals(Offset(-50f, 0f), zoom.offset)
        zoom.change(Offset(50f, 100f), Offset(500f, 500f), 1f)
        assertEquals(Offset(50f, 0f), zoom.offset)
        zoom.change(Offset.Zero, Offset.Zero, 100f)
        assertEquals(8f, zoom.scale)
        zoom.change(Offset.Zero, Offset.Zero, 0.01f)
        assertEquals(1f, zoom.scale)
        assertEquals(0f, zoom.offset.getDistance())
    }

    @Test
    fun aSavedFileIsNamedAfterItsTypeAndNothingElse() {
        assertEquals("map.png", pictureFileName("map.png", "image/png"))
        assertEquals("map.jpg", pictureFileName("map.png", "image/jpeg"))
        assertEquals("passwd.webp", pictureFileName("../../etc/passwd", "image/webp"))
        assertEquals("setup.apk.png", pictureFileName("setup.apk", "image/png"))
        assertEquals("picture.gif", pictureFileName("...", "image/gif"))
        assertEquals(84, pictureFileName("x".repeat(500), "image/png").length)
    }
}
