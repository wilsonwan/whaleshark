package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs

internal fun Modifier.controlsDesktop(zoom: PictureZoom, typing: DeviceTyping) =
    pointerInput(zoom, typing) {
        val step = 40.dp.toPx()
        fun pointer(at: Offset, buttons: Int) {
            typing.act(DeviceInputs.pointer(buttons, at.x, at.y))
        }
        awaitEachGesture {
            val first = awaitFirstDown()
            val start = zoom.shareAt(first.position)
            if (start.x !in 0f..1f || start.y !in 0f..1f) return@awaitEachGesture
            first.consume()
            var drag: Offset? = null
            var scroll = false
            var done = false
            try {
                val tap =
                    withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                        while (!done && drag == null && !scroll) {
                            val event = awaitPointerEvent()
                            val one = event.changes.first()
                            if (one.isConsumed) return@withTimeoutOrNull false
                            when {
                                event.changes.size > 1 -> scroll = true
                                !one.pressed -> done = true
                                (one.position - first.position).getDistance() >
                                    viewConfiguration.touchSlop -> {
                                    pointer(start, 1)
                                    drag = zoom.shareAt(one.position)
                                    pointer(checkNotNull(drag), 1)
                                }
                            }
                            event.changes.forEach { it.consume() }
                        }
                        done
                    }
                if (tap != false) {
                    pointer(start, if (tap == null) 4 else 1)
                    pointer(start, 0)
                    return@awaitEachGesture
                }
                while (drag != null || scroll) {
                    val event = awaitPointerEvent()
                    val one = event.changes.first()
                    if (one.isConsumed) break
                    if (event.changes.size > 1) {
                        drag?.let { pointer(it, 0) }
                        drag = null
                        scroll = true
                        val pan = event.calculatePan()
                        val center = event.calculateCentroid()
                        if (center.isSpecified && pan != Offset.Zero) {
                            val at = zoom.shareAt(center)
                            typing.act(
                                DeviceInputs.scroll(at.x, at.y, -pan.x / step, -pan.y / step)
                            )
                        }
                    } else if (scroll) break
                    else {
                        drag = zoom.shareAt(one.position)
                        if (one.pressed) pointer(checkNotNull(drag), 1)
                    }
                    event.changes.forEach { it.consume() }
                    if (!one.pressed) break
                }
            } finally {
                drag?.let { pointer(it, 0) }
            }
        }
    }
