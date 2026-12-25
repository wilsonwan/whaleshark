package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChangedIgnoreConsumed
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.MAX_DEVICE_FINGERS
import io.github.wilsonwan.whaleshark.protocol.TouchPhase

/**
 * Where the device is touched, from 0 to 1, when its picture is drawn a quarter clockwise or not.
 */
internal fun placeOnDevice(at: Offset, picture: IntSize, turned: Boolean): Offset {
    val across = at.x / picture.width.coerceAtLeast(1)
    val down = at.y / picture.height.coerceAtLeast(1)
    return if (turned) Offset(down, 1 - across) else Offset(across, down)
}

/** Gives every finger on the picture of a device to [act], as frames for that device. */
internal fun Modifier.touchesDevice(turned: Boolean, act: (ByteArray) -> Unit) =
    systemGestureExclusion().pointerInput(turned, act) {
        val fingers = mutableMapOf<PointerId, Int>()
        val places = mutableMapOf<PointerId, Offset>()
        fun send(phase: TouchPhase, id: PointerId) {
            val finger = fingers[id] ?: return
            val place = places.getValue(id)
            act(DeviceInputs.touch(phase, finger, place.x, place.y))
        }
        fun lift(phase: TouchPhase, id: PointerId) {
            send(phase, id)
            fingers -= id
            places -= id
        }
        try {
            awaitPointerEventScope {
                while (true) {
                    for (change in awaitPointerEvent(PointerEventPass.Initial).changes) {
                        val id = change.id
                        // Compose reports a gesture that Android took away as an up that is already
                        // consumed.
                        val takenAway = change.isConsumed
                        if (id in fingers || change.changedToDownIgnoreConsumed())
                            places[id] = placeOnDevice(change.position, size, turned)
                        when {
                            change.changedToDownIgnoreConsumed() ->
                                (0 until MAX_DEVICE_FINGERS)
                                    .find { it !in fingers.values }
                                    ?.let {
                                        fingers[id] = it
                                        send(TouchPhase.DOWN, id)
                                    }
                            change.changedToUpIgnoreConsumed() ->
                                lift(if (takenAway) TouchPhase.CANCEL else TouchPhase.UP, id)
                            change.positionChangedIgnoreConsumed() -> send(TouchPhase.MOVE, id)
                        }
                        change.consume()
                    }
                }
            }
        } finally {
            for (id in fingers.keys.toList()) lift(TouchPhase.CANCEL, id)
        }
    }
