package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** A star that keeps a model among the starred ones, or takes it out. */
@Composable
internal fun StarToggle(starred: Boolean, name: String, toggle: () -> Unit) {
    Box(
        Modifier.size(touchTarget)
            .clip(CircleShape)
            .toggleable(starred, role = Role.Checkbox) { toggle() }
            .semantics { contentDescription = "Star ${revealHidden(name).text}" },
        contentAlignment = Alignment.Center,
    ) {
        StarMark(starred, Modifier.size(20.dp))
    }
}

@Composable
internal fun StarMark(filled: Boolean, modifier: Modifier) {
    val gold = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    val line = if (filled) gold else LocalContentColor.current
    Spacer(
        modifier.drawWithCache {
            val path = starPath(size.minDimension)
            val stroke = Stroke(1.6.dp.toPx(), join = StrokeJoin.Round)
            onDrawBehind {
                if (filled) drawPath(path, gold)
                drawPath(path, line, style = stroke)
            }
        }
    )
}

private fun starPath(side: Float): Path {
    val outer = side * 0.47f
    val inner = outer * 0.45f
    val center = Offset(side / 2, side * 0.53f)
    return Path().apply {
        for (point in 0 until 10) {
            val radius = if (point % 2 == 0) outer else inner
            val angle = -PI / 2 + point * PI / 5
            val x = center.x + radius * cos(angle).toFloat()
            val y = center.y + radius * sin(angle).toFloat()
            if (point == 0) moveTo(x, y) else lineTo(x, y)
        }
        close()
    }
}
