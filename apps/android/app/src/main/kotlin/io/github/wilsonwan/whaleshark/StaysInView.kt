package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

private val roomBeside = 12.dp

/**
 * Scrolls [row], whose direct child this is, so that all of this can be seen while it is [chosen].
 * What the row stands in does not move.
 */
@Composable
internal fun Modifier.staysInView(chosen: Boolean, row: ScrollState): Modifier {
    if (!chosen) return this
    var place by remember { mutableStateOf<IntRange?>(null) }
    val room = with(LocalDensity.current) { roomBeside.roundToPx() }
    LaunchedEffect(row, place, room, row.viewportSize) {
        val shown = place ?: return@LaunchedEffect
        val start = shown.first - room
        val least = (shown.last + room - row.viewportSize).coerceAtMost(start)
        row.animateScrollTo(row.value.coerceIn(least, start).coerceAtLeast(0))
    }
    return onPlaced {
        val start = it.positionInParent().x.roundToInt()
        place = start..start + it.size.width
    }
}
