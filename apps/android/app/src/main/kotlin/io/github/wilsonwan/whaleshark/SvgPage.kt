package io.github.wilsonwan.whaleshark

import android.content.Context
import android.view.View.MeasureSpec
import androidx.compose.ui.unit.IntSize
import java.util.Base64
import kotlin.math.sqrt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

internal const val SVG_TYPE = "image/svg+xml"

private val said = Regex("size ([0-9]{1,6}) ([0-9]{1,6})")
private const val ANSWER = "data:image/png;base64,"

/** The most pixels for [room] that a picture may take. */
private fun PictureRoom.bounded(): IntSize {
    val scale = minOf(1.0, sqrt(MAX_DRAWN_PIXELS.toDouble() / (width.toLong() * height)))
    return IntSize(
        (width * scale).toInt().coerceAtLeast(1),
        (height * scale).toInt().coerceAtLeast(1),
    )
}

/**
 * The page that draws an SVG for [room]. In an image an SVG runs no script and loads nothing, and
 * the page itself has no network. The image is drawn on a canvas and never put into the page: a
 * canvas that is read often is painted in the process of the page.
 */
internal fun svgPage(svg: ByteArray, room: PictureRoom): ByteArray {
    val most = room.bounded()
    return """
    <!doctype html>
    <script>
    let picture = "";
    const image = new Image();
    image.onerror = () => console.log("size 0 0");
    image.onload = () => {
      const { naturalWidth: width, naturalHeight: height } = image;
      const scale = Math.min(${most.width} / width, ${most.height} / height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.min(${most.width}, Math.round(width * scale)));
      canvas.height = Math.max(1, Math.min(${most.height}, Math.round(height * scale)));
      const pen = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
      pen.fillStyle = "white";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      picture = canvas.toDataURL("image/png");
      console.log("size " + width + " " + height);
    };
    image.src = "data:$SVG_TYPE;base64,${Base64.getEncoder().encodeToString(svg)}";
    </script>
    """
        .trimIndent()
        .encodeToByteArray()
}

/** An SVG in a page that is in no window and is never painted. */
internal class SvgPage(context: Context, private val worker: CoroutineDispatcher) {
    val frame = PageFrame(context)
    private val size = CompletableDeferred<IntSize?>()
    private val answer = CompletableDeferred<String>()

    /** What the [page] of [svgPage] drew, or null when its SVG is none that can be drawn. */
    suspend fun draw(page: ByteArray): DecodedPicture? {
        frame.logged = { message ->
            said.matchEntire(message.message())?.destructured?.let { (width, height) ->
                size.complete(IntSize(width.toInt(), height.toInt()))
            }
        }
        frame.load(page, { true }, { size.complete(null) })
        val exact = MeasureSpec.makeMeasureSpec(1, MeasureSpec.EXACTLY)
        frame.measure(exact, exact)
        frame.layout(0, 0, 1, 1)
        val natural = size.await()?.takeIf { it.width > 0 && it.height > 0 } ?: return null
        frame.ask("picture") { answer.complete(it) }
        val given = answer.await().removeSurrounding("\"")
        return withContext(worker) {
            val png =
                try {
                    Base64.getDecoder().decode(given.removePrefix(ANSWER))
                } catch (_: IllegalArgumentException) {
                    return@withContext null
                }
            decodePicture(png, fullRoom)?.let {
                it.bitmap.setHasAlpha(false)
                DecodedPicture(it.bitmap, natural)
            }
        }
    }
}
