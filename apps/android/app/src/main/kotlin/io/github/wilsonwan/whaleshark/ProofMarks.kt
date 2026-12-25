package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as PaintColor
import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt

/** The longest side of a picture that goes to the agent with a note, in pixels. */
internal const val MAX_STILL_SIDE = 1600
private const val STILL_QUALITY = 90
private const val PINS_ACROSS = 24f
private const val SMALLEST_PIN = 11f

internal class MarkColors(val fill: Color, val ink: Color, val edge: Color)

@Composable
@ReadOnlyComposable
internal fun markColors() =
    MarkColors(
        LocalWhalesharkColors.current[ColorTokens.mark],
        LocalWhalesharkColors.current[ColorTokens.markFg],
        MaterialTheme.colorScheme.surface,
    )

@Composable
internal fun Pin(number: Int, modifier: Modifier = Modifier, size: Dp = 26.dp) {
    val colors = markColors()
    Box(
        modifier.size(size).background(colors.edge, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(size - 4.dp).background(colors.fill, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                "$number",
                color = colors.ink,
                fontSize = with(LocalDensity.current) { (size / 2).toSp() },
                lineHeight = with(LocalDensity.current) { (size / 2).toSp() },
                style = MaterialTheme.typography.labelMedium,
            )
        }
    }
}

private fun Bitmap.jpeg(): ByteArray {
    val out = ByteArrayOutputStream()
    compress(Bitmap.CompressFormat.JPEG, STILL_QUALITY, out)
    return out.toByteArray()
}

/** A copy of this that is small enough to send, on white where it is clear. */
private fun Bitmap.still(): Bitmap {
    val part = minOf(1f, MAX_STILL_SIDE.toFloat() / maxOf(width, height))
    val across = (width * part).roundToInt().coerceAtLeast(1)
    val down = (height * part).roundToInt().coerceAtLeast(1)
    val still = createBitmap(across, down)
    val canvas = Canvas(still)
    canvas.drawColor(PaintColor.WHITE)
    canvas.drawBitmap(if (part == 1f) this else scale(across, down), 0f, 0f, null)
    return still
}

/** What was shown when the person marked a place, small enough to keep and to send. */
internal fun stillOf(shown: Bitmap) = shown.still().jpeg()

/** The picture in [file] with a pin [number] on it, as a JPEG. Null when it cannot be drawn. */
internal fun markedPicture(
    file: ByteArray,
    x: Double,
    y: Double,
    number: Int,
    colors: MarkColors,
): ByteArray? {
    val drawn = decodePicture(file, PictureRoom(MAX_STILL_SIDE, MAX_STILL_SIDE)) ?: return null
    val still = drawn.bitmap.still()
    val radius = maxOf(SMALLEST_PIN, minOf(still.width, still.height) / PINS_ACROSS)
    val across = (still.width * x).toFloat()
    val down = (still.height * y).toFloat()
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    val canvas = Canvas(still)
    paint.color = colors.edge.toArgb()
    canvas.drawCircle(across, down, radius * 1.2f, paint)
    paint.color = colors.fill.toArgb()
    canvas.drawCircle(across, down, radius, paint)
    paint.color = colors.ink.toArgb()
    paint.textAlign = Paint.Align.CENTER
    paint.textSize = radius * 1.2f
    paint.typeface = Typeface.DEFAULT_BOLD
    canvas.drawText("$number", across, down - (paint.ascent() + paint.descent()) / 2, paint)
    return still.jpeg()
}
