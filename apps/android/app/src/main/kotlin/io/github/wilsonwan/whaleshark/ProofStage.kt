package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.toSize
import kotlin.math.roundToInt

/** A pin on what is under review. The one that is being written has nothing to [open]. */
internal class StagePin(
    val number: Int,
    val note: ProofNote,
    val open: (() -> Unit)?,
)

/** The place in a picture that is under the place [at] of the screen, from 0 to 1 a side. */
internal fun PictureZoom.shareAt(at: Offset): Offset {
    val from = (at - room.center - offset) / scale
    return Offset(from.x / fitted.width + 0.5f, from.y / fitted.height + 0.5f)
}

/** Where the place [share] of a picture is on the screen. */
internal fun PictureZoom.placeOf(share: Offset) =
    room.center + offset + Offset(share.x - 0.5f, share.y - 0.5f).times(fitted) * scale

private fun Offset.times(size: Size) = Offset(x * size.width, y * size.height)

/**
 * A picture of [size] as large as it fits, with its [pins]. A touch gives [mark] its place, and two
 * fingers make the picture larger. Without a size the picture fills the room.
 */
@Composable
internal fun ProofStage(
    size: IntSize?,
    label: String,
    pins: List<StagePin>,
    modifier: Modifier = Modifier,
    zooms: Boolean = true,
    mark: ((x: Double, y: Double) -> Unit)?,
    content: @Composable (Modifier) -> Unit,
) {
    val zoom = remember(size) { PictureZoom() }
    val touch by rememberUpdatedState(mark)
    BoxWithConstraints(modifier.clipToBounds().testTag("proof-stage"), Alignment.Center) {
        val room = Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat())
        val whole = size?.toSize() ?: room
        val part = minOf(room.width / whole.width, room.height / whole.height)
        val fitted = whole * part
        SideEffect {
            zoom.room = room
            zoom.fitted = fitted
        }
        val marks =
            if (mark == null) Modifier
            else
                Modifier.semantics {
                        onClick("Mark the middle") {
                            touch?.invoke(0.5, 0.5)
                            true
                        }
                    }
                    .pointerInput(zoom) {
                        detectTapGestures { at ->
                            val share = zoom.shareAt(at)
                            if (share.x in 0f..1f && share.y in 0f..1f)
                                touch?.invoke(share.x.toDouble(), share.y.toDouble())
                        }
                    }
        val density = LocalDensity.current
        val area = with(density) { Modifier.size(fitted.width.toDp(), fitted.height.toDp()) }
        content(
            area.graphicsLayer {
                scaleX = zoom.scale
                scaleY = zoom.scale
                translationX = zoom.offset.x
                translationY = zoom.offset.y
            }
        )
        if (mark != null || zooms)
            Box(
                Modifier.fillMaxSize()
                    .testTag("proof-touch")
                    .semantics { contentDescription = label }
                    .then(marks)
                    .then(if (zooms) Modifier.zooms(zoom) else Modifier)
            )
        Box(Modifier.fillMaxSize()) {
            for (pin in pins) PlacedPin(pin) {
                val share = Offset(pin.note.x.toFloat(), pin.note.y.toFloat())
                if (zoom.room == Size.Zero) Offset(share.x * room.width, share.y * room.height)
                else zoom.placeOf(share)
            }
        }
    }
}

@Composable
private fun PlacedPin(pin: StagePin, place: () -> Offset) {
    val half = with(LocalDensity.current) { touchTarget.toPx() / 2 }
    Box(
        Modifier.offset {
                val at = place()
                IntOffset((at.x - half).roundToInt(), (at.y - half).roundToInt())
            }
            .size(touchTarget)
            .testTag("proof-pin-${pin.number}")
            .semantics { contentDescription = "Note ${pin.number}" }
            .then(
                if (pin.open == null) Modifier
                else Modifier.clickable(onClickLabel = "Change", role = Role.Button) { pin.open() }
            ),
        contentAlignment = Alignment.Center,
    ) {
        Pin(pin.number)
    }
}
