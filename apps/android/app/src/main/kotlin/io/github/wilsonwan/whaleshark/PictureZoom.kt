package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.util.lerp

private const val MOST = 8f
private const val STEP = 3f
private const val ZOOM_TIME = 220

/** How much larger a picture is drawn than it fits, and how far it is moved from the middle. */
@Stable
internal class PictureZoom {
    var scale by mutableFloatStateOf(1f)
        private set

    var offset by mutableStateOf(Offset.Zero)
        private set

    val zoomed
        get() = scale > 1f

    /** The place for the picture. */
    var room = Size.Zero

    /** The picture where it fits into the [room] whole. */
    var fitted by mutableStateOf(Size.Zero)

    /** The size of the picture as it is shown now, with the parts outside the [room]. */
    val shown
        get() = fitted * scale

    /** Makes the picture [by] times as large. What is under [at] stays there and moves by [pan]. */
    fun change(at: Offset, pan: Offset, by: Float) {
        val next = (scale * by).coerceIn(1f, MOST)
        place(next, held(at, next) + pan)
    }

    fun reset() {
        scale = 1f
        offset = Offset.Zero
    }

    private fun held(at: Offset, next: Float): Offset {
        val from = at - room.center
        return from - (from - offset) * (next / scale)
    }

    private fun place(next: Float, moved: Offset) {
        scale = next
        val across = ((fitted.width * next - room.width) / 2).coerceAtLeast(0f)
        val down = ((fitted.height * next - room.height) / 2).coerceAtLeast(0f)
        offset = Offset(moved.x.coerceIn(-across, across), moved.y.coerceIn(-down, down))
    }

    /** Between the whole picture and a larger one, with what is under [at] kept there. */
    suspend fun toggle(at: Offset = room.center) {
        val from = scale
        val start = offset
        val to = if (zoomed) 1f else STEP
        val end = if (zoomed) Offset.Zero else held(at, to)
        Animatable(0f).animateTo(1f, tween(ZOOM_TIME)) {
            place(lerp(from, to, value), lerp(start, end, value))
        }
    }
}

/** Two fingers zoom, and one moves a zoomed picture. The rest is left to what is around it. */
internal fun Modifier.zooms(zoom: PictureZoom) =
    pointerInput(zoom) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false)
            do {
                val event = awaitPointerEvent()
                val fingers = event.changes.count { it.pressed }
                if (fingers > 1 || fingers == 1 && zoom.zoomed) {
                    val by = event.calculateZoom()
                    val pan = event.calculatePan()
                    if (by != 1f || pan != Offset.Zero)
                        zoom.change(event.calculateCentroid(useCurrent = false), pan, by)
                    event.changes.forEach { if (it.positionChanged()) it.consume() }
                }
            } while (event.changes.any { it.pressed })
        }
    }
