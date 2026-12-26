package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationSource
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.util.lerp
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.collectLatest

internal data class KeyboardFrame(val source: Int, val bottom: Int, val target: Int) {
    val moving
        get() = source != target && (source == 0 || target == 0)

    fun progress(from: Float): Float {
        val fraction = ((bottom - source).toFloat() / (target - source)).coerceIn(0f, 1f)
        return lerp(from, if (target == 0) 0f else 1f, fraction)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun messageMotion(open: Boolean, followsKeyboard: Boolean): State<Float> {
    val density = LocalDensity.current
    val window = LocalWindowInfo.current
    val ime = WindowInsets.ime
    val source = WindowInsets.imeAnimationSource
    val target = WindowInsets.imeAnimationTarget
    val end = if (open) 1f else 0f
    val progress = remember { Animatable(end) }
    val enabled = ValueAnimator.areAnimatorsEnabled()
    val closing = !open && progress.value > 0f
    LaunchedEffect(open, followsKeyboard, closing, density, enabled) {
        var start = progress.value
        var previous: KeyboardFrame? = null
        snapshotFlow {
            KeyboardFrame(
                    source.getBottom(density),
                    ime.getBottom(density),
                    target.getBottom(density),
                )
                .takeIf {
                    enabled &&
                        window.isWindowFocused &&
                        (followsKeyboard || closing && it.target == 0) &&
                        (it.moving || it.target > it.source && it.source > 0 && progress.value < 1f)
                }
        }
            .collectLatest { frame ->
                if (frame == null) {
                    previous = null
                    if (!enabled) progress.snapTo(end)
                    else if (progress.value != end)
                        progress.animateTo(end, tween(if (open) 260 else 160))
                } else {
                    if (previous?.target != frame.target || previous?.source != frame.source)
                        start = progress.value
                    previous = frame
                    progress.snapTo(frame.progress(start))
                }
            }
    }
    return if (enabled) progress.asState() else rememberUpdatedState(end)
}

internal fun Modifier.reveal(share: Float) =
    clipToBounds()
        .graphicsLayer { alpha = share }
        .layout { measurable, constraints ->
            val child = measurable.measure(constraints)
            val height = (child.height * share).roundToInt()
            layout(child.width, height) { child.place(0, height - child.height) }
        }
