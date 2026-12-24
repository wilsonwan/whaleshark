package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.roundToIntRect
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlin.math.roundToInt

private val lineShape = RoundedCornerShape(16.dp)
private val lineWidth = 560.dp

/** The place over the pages for short lines that go away by themselves. */
internal class FloatingPlace {
    private val feet = mutableStateMapOf<Any, Rect>()
    val announcements = SnackbarHostState()

    /** The place in the window of the lines that offer Undo, while there are any. */
    var undo by mutableStateOf<Rect?>(null)

    /** The place in the window of the highest foot of the shown pages. */
    val foot: Rect?
        get() = feet.values.minByOrNull { it.top }

    fun stands(page: Any, foot: Rect) {
        feet[page] = foot
    }

    fun leaves(page: Any) {
        feet.remove(page)
    }
}

internal val LocalFloatingPlace = staticCompositionLocalOf<FloatingPlace?> { null }

/** Keeps the floating lines above this foot of a page. */
@Composable
internal fun Modifier.keepsLinesAbove(): Modifier {
    val place = LocalFloatingPlace.current ?: return this
    val page = remember { Any() }
    DisposableEffect(place, page) { onDispose { place.leaves(page) } }
    return onGloballyPositioned { place.stands(page, it.boundsInWindow(clipBounds = false)) }
}

/** Ends this part of a page above the lines that offer Undo, so that they cover none of it. */
@Composable
internal fun Modifier.endsAboveUndo(): Modifier {
    val place = LocalFloatingPlace.current ?: return this
    var bounds by remember { mutableStateOf(Rect.Zero) }
    val covered by
        remember(place) {
            derivedStateOf {
                val undo = place.undo
                if (undo == null || undo.left >= bounds.right || undo.right <= bounds.left) 0
                else (bounds.bottom - undo.top).roundToInt().coerceAtLeast(0)
            }
        }
    return onGloballyPositioned { bounds = it.boundsInWindow(clipBounds = false) }
        .padding(bottom = with(LocalDensity.current) { covered.toDp() })
}

/**
 * Draws [lines] over the pages, above the [bar], the keyboard and the foot of the shown page, and
 * as wide as that foot at most.
 */
@Composable
internal fun FloatingLines(place: FloatingPlace, bar: Dp, lines: @Composable () -> Unit) {
    var origin by remember { mutableStateOf(Offset.Zero) }
    val insets = WindowInsets.safeDrawing
    Layout(
        {
            Column(Modifier.widthIn(max = lineWidth)) {
                Column(
                    Modifier.onGloballyPositioned {
                        place.undo =
                            it.boundsInWindow(clipBounds = false).takeIf { box -> box.height > 0 }
                    }
                ) {
                    lines()
                }
                SnackbarHost(place.announcements) { shown ->
                    FloatingLine(Modifier.testTag("announcement")) {
                        Text(
                            shown.visuals.message,
                            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
        },
        Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInWindow() },
    ) { (column), constraints ->
        val foot = place.foot?.translate(-origin)?.roundToIntRect()
        val left = foot?.left?.coerceIn(0, constraints.maxWidth) ?: 0
        val right = foot?.right?.coerceIn(left, constraints.maxWidth) ?: constraints.maxWidth
        val drawn = column.measure(Constraints(maxWidth = right - left))
        layout(constraints.maxWidth, constraints.maxHeight) {
            val edge = constraints.maxHeight - maxOf(bar.roundToPx(), insets.getBottom(this@Layout))
            drawn.place(
                (left + right - drawn.width) / 2,
                (minOf(edge, foot?.top ?: edge) - drawn.height).coerceAtLeast(0),
            )
        }
    }
}

@Composable
internal fun FloatingLine(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val look = LocalLookColors.current
    Surface(
        modifier.padding(horizontal = 12.dp, vertical = 8.dp),
        lineShape,
        look.box,
        MaterialTheme.colorScheme.onSurface,
        shadowElevation = 3.dp,
        border = BorderStroke(1.dp, look.boxLine),
        content = content,
    )
}
