package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.runtime.Composable
import androidx.compose.runtime.FloatState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.MotionDurationScale
import kotlin.math.ceil
import kotlin.math.roundToInt
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

/**
 * A movement that repeats every [period] milliseconds. Between two changes of [at] nothing is
 * drawn, so a mark can move for hours at little cost. It is [still] when the person removed
 * animations.
 */
internal class Movement(val period: Int, val still: Float, val at: (time: Int) -> Float) {
    private val changes = (1 until period).filter { at(it) != at(it - 1) }

    fun nextChange(time: Int) = changes.find { it > time } ?: period
}

private const val PULSE_LOW = 0.35f
private const val PULSE_LEVELS = 10

/** Fades between faint and full, each way in [time] milliseconds. */
internal fun pulse(time: Int, easing: Easing) =
    Movement(2 * time, still = 1f) {
        val way = easing.transform(minOf(it, 2 * time - it).toFloat() / time)
        PULSE_LOW + (1 - PULSE_LOW) * (way * PULSE_LEVELS).roundToInt() / PULSE_LEVELS
    }

@Composable
internal fun rememberMovement(movement: Movement): FloatState {
    val value = remember(movement) { mutableFloatStateOf(movement.still) }
    LaunchedEffect(movement) {
        val motion = currentCoroutineContext()[MotionDurationScale]
        fun scale() = motion?.scaleFactor?.toDouble() ?: 1.0
        // The first read of Compose's own scale writes a state, which snapshotFlow does not allow.
        scale()
        snapshotFlow(::scale).collectLatest { scale ->
            value.floatValue = movement.still
            while (scale > 0) {
                val frame = withInfiniteAnimationFrameMillis { it }
                val time = (frame / scale % movement.period).toInt()
                value.floatValue = movement.at(time)
                delay(ceil((movement.nextChange(time) - time) * scale).toLong())
            }
        }
    }
    return value
}
