package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import androidx.compose.ui.unit.IntSize
import java.io.IOException
import java.nio.ByteBuffer

/** The pixels a picture gets on the screen. It fills them all, or fits into them whole. */
internal data class PictureRoom(val width: Int, val height: Int, val fill: Boolean = false)

/** A picture as it is drawn, and the [size] its file gives it. */
internal class DecodedPicture(val bitmap: Bitmap, val size: IntSize)

/** What the whole screen gives a picture, so that it stays sharp when it is made larger. */
internal val fullRoom = PictureRoom(4096, 4096)

/**
 * A JPEG is decoded at a smaller size at once. The other types take memory for all their pixels.
 */
private const val MAX_JPEG_PIXELS = 128_000_000L
private const val MAX_OTHER_PIXELS = 40_000_000L
internal const val MAX_DRAWN_PIXELS = 8_000_000L

/** By how much a picture of [size] is made smaller for [room], as a whole number. */
internal fun sampleFor(size: IntSize, room: PictureRoom): Int {
    val across = size.width / room.width.coerceAtLeast(1)
    val down = size.height / room.height.coerceAtLeast(1)
    var sample = (if (room.fill) minOf(across, down) else maxOf(across, down)).coerceAtLeast(1)
    while ((size.width / sample).toLong() * (size.height / sample) > MAX_DRAWN_PIXELS) sample++
    return sample
}

private class TooManyPixels : IOException()

/** The first frame of the image in [data] for [room], or null when it cannot be drawn whole. */
internal fun decodePicture(data: ByteArray, room: PictureRoom): DecodedPicture? =
    try {
        var size = IntSize.Zero
        val bitmap =
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data))) {
                decoder,
                info,
                _ ->
                size = IntSize(info.size.width, info.size.height)
                val most = if (info.mimeType == "image/jpeg") MAX_JPEG_PIXELS else MAX_OTHER_PIXELS
                if (size.width.toLong() * size.height > most) throw TooManyPixels()
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSampleSize(sampleFor(size, room))
            }
        DecodedPicture(bitmap, size)
    } catch (_: IOException) {
        null
    } catch (_: RuntimeException) {
        null
    } catch (_: OutOfMemoryError) {
        null
    }
