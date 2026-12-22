package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

internal val pullFull = 64.dp
internal val pullRest = 58.dp
private val pullMost = 96.dp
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

/** How far the list of a page is pulled down, in pixels. */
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

    /** Beyond the full pull the list follows the finger at half its speed. */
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

/**
 * A list that makes room for the ring above it while it is pulled or refreshes. It is only as high
 * as its list where the [modifier] lets it.
 */
@Composable
internal fun PullArea(
    pull: PullState,
    refresh: Refresh?,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val going = refresh?.going == true
    SideEffect { pull.measure(density) }
    LaunchedEffect(pull, going, pull.releases, density) { pull.settle(going, density) }
    Layout(
        contents = listOf({ if (pull.shown) PullRing(pull, going) }, { Box { content() } }),
        modifier = modifier.clipToBounds(),
    ) { (ring, list), constraints ->
        val distance = pull.distance.roundToInt()
        val room = (constraints.maxHeight - distance).coerceAtLeast(0)
        val least = (constraints.minHeight - distance).coerceAtLeast(0)
        val width = constraints.maxWidth
        val body = list.first().measure(Constraints(width, width, least, room))
        val mark = ring.firstOrNull()?.measure(Constraints())
        layout(width, constraints.constrainHeight(body.height + distance)) {
            mark?.place((width - mark.width) / 2, (distance - mark.height) / 2)
            body.place(0, distance)
        }
    }
}

@Composable
private fun PullRing(pull: PullState, going: Boolean) {
    val colors = MaterialTheme.colorScheme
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
        Modifier.size(ringSize)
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
