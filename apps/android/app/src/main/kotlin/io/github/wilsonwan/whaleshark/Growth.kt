package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.layout
import androidx.compose.ui.util.lerp

/** Leads the height of a layout from what it was to what it is after a change. */
internal class Growth(
    private val last: IntArray,
    private val progress: Animatable<Float, AnimationVector1D>,
) {
    private val from = last[0]
    val share
        get() = progress.value

    /** The height to take now on the way to [target]. */
    fun height(target: Int): Int {
        val now = if (from == 0) target else lerp(from, target, share)
        last[0] = now
        return now
    }
}

/** Starts anew each time the [state] changes, but not for the first one. */
@Composable
internal fun rememberGrowth(state: Any?, millis: Int): Growth {
    val last = remember { IntArray(1) }
    val progress =
        remember(state) {
            Animatable(if (last[0] == 0 || !ValueAnimator.areAnimatorsEnabled()) 1f else 0f)
        }
    LaunchedEffect(progress) {
        progress.animateTo(1f, tween(millis, easing = FastOutSlowInEasing))
    }
    return remember(state) { Growth(last, progress) }
}

/** What stands at the bottom grows upward, with its top edge in sight. */
internal fun Modifier.grows(growth: Growth): Modifier =
    clipToBounds().layout { measurable, constraints ->
        val content = measurable.measure(constraints)
        layout(content.width, growth.height(content.height)) { content.place(0, 0) }
    }
