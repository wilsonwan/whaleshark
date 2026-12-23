package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlin.math.roundToInt

internal val pullFull = 64.dp
internal val pullRest = 58.dp
private val pullMost = 96.dp
private val discSize = 40.dp
private val ringSize = 24.dp
private const val RING_TURN = 900
private const val RING_ARC = 0.72f

/** What a pull on the list of a page does. */
internal class Refresh(val going: Boolean, val start: () -> Unit)

/** The way to a [refresh] for a person who cannot pull. */
internal fun Modifier.refreshes(refresh: Refresh?) =
    if (refresh == null) this
    else
        semantics {
            customActions =
                listOf(
                    CustomAccessibilityAction("Refresh") {
                        refresh.start()
                        true
                    }
                )
        }

/** How far the ring of a list is pulled down, in pixels. */
@Stable
internal class PullState {
    var distance by mutableFloatStateOf(0f)
        private set

    var releases by mutableIntStateOf(0)
        private set

    private var held = false
    private var full = 1f
    private var most = 1f

    val shown by derivedStateOf { distance > 0f }

    fun measure(density: Density) =
        with(density) {
            full = pullFull.toPx()
            most = pullMost.toPx()
        }

    /** From 0 to 1, where letting go refreshes. */
    fun progress() = (distance / full).coerceAtMost(1f)

    /** Beyond the full pull the ring follows the finger at half its speed. */
    fun pull(pixels: Float) {
        held = true
        val far = distance + if (distance >= full) pixels / 2 else pixels
        distance =
            (if (distance < full && far > full) full + (far - full) / 2 else far).coerceAtMost(most)
    }

    /** Takes back a pull and returns the part of [pixels], which is negative, that it used. */
    fun push(pixels: Float): Float {
        if (!held) return 0f
        val used = pixels.coerceAtLeast(-distance)
        distance += used
        return used
    }

    /** Whether there was a pull. Starts [refresh] when it was far enough. */
    fun release(refresh: () -> Unit): Boolean {
        if (!held) return false
        val pulled = distance > 0f
        held = false
        if (distance >= full) refresh()
        releases++
        return pulled
    }

    suspend fun settle(going: Boolean, density: Density) {
        if (held) return
        val target = if (going) with(density) { pullRest.toPx() } else 0f
        if (distance != target)
            animate(distance, target, animationSpec = tween(if (going) 200 else 150)) { value, _ ->
                if (!held) distance = value
            }
    }
}

/** Gives a drag on a list first to a pull that goes on, and to a new one where the list ends. */
private class PullScroll(private val pull: PullState, private val refresh: () -> Refresh?) :
    NestedScrollConnection {
    override fun onPreScroll(available: Offset, source: NestedScrollSource) =
        if (available.y < 0) Offset(0f, pull.push(available.y)) else Offset.Zero

    override fun onPostScroll(
        consumed: Offset,
        available: Offset,
        source: NestedScrollSource,
    ): Offset {
        if (available.y <= 0 || source != NestedScrollSource.UserInput || refresh()?.going != false)
            return Offset.Zero
        pull.pull(available.y)
        return available.copy(x = 0f)
    }

    override suspend fun onPreFling(available: Velocity) =
        if (pull.release { refresh()?.start() }) available else Velocity.Zero
}

/** A list that stays in its place while it is pulled or refreshes, with the ring over its top. */
@Composable
internal fun PullArea(
    refresh: Refresh?,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val going = refresh?.going == true
    val current = rememberUpdatedState(refresh)
    val pull = remember { PullState() }
    val scroll = remember(pull) { PullScroll(pull) { current.value } }
    SideEffect { pull.measure(density) }
    LaunchedEffect(pull, going, pull.releases, density) { pull.settle(going, density) }
    Box(modifier.nestedScroll(scroll).clipToBounds()) {
        content()
        PullRing(pull, going, Modifier.align(Alignment.TopCenter))
    }
}

@Composable
private fun PullRing(pull: PullState, going: Boolean, modifier: Modifier) {
    if (!pull.shown) return
    val colors = MaterialTheme.colorScheme
    val look = LocalLookColors.current
    val turn =
        if (going)
            rememberInfiniteTransition("refresh")
                .animateFloat(
                    0f,
                    360f,
                    infiniteRepeatable(tween(RING_TURN, easing = LinearEasing)),
                    "turn",
                )
        else null
    val track = colors.surfaceContainerHigh
    val arc = colors.primary
    Box(
        modifier
            .offset { IntOffset(0, (pull.distance - discSize.toPx()).roundToInt()) }
            .size(discSize)
            .shadow(3.dp, CircleShape)
            .background(look.box, CircleShape)
            .border(1.dp, look.boxLine, CircleShape)
            .padding((discSize - ringSize) / 2)
            .testTag("refresh-ring")
            .semantics {
                if (going) {
                    contentDescription = "Refreshing"
                    liveRegion = LiveRegionMode.Polite
                }
            }
            .drawBehind {
                val line = Stroke(3.dp.toPx(), cap = StrokeCap.Round)
                val inner = size.minDimension - line.width
                val corner = Offset(line.width / 2, line.width / 2)
                val box = Size(inner, inner)
                val sweep = if (turn == null) pull.progress() else RING_ARC
                drawArc(track, 0f, 360f, false, corner, box, style = line)
                drawArc(
                    arc,
                    (turn?.value ?: 0f) - 90f,
                    360f * sweep,
                    false,
                    corner,
                    box,
                    style = line,
                )
            }
    )
}
