package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** A mark without colours of its own is [tinted] with the colour of the text around it. */
class AgentMark(val image: ImageVector, val tinted: Boolean)

internal fun agentMark(id: String, size: Float, vararg paths: Pair<String, Color?>): AgentMark {
    val image =
        ImageVector.Builder(id, 24.dp, 24.dp, viewportWidth = size, viewportHeight = size).apply {
            for ((data, fill) in paths) addPath(
                addPathNodes(data),
                pathFillType = if (fill == null) PathFillType.EvenOdd else PathFillType.NonZero,
                fill = SolidColor(fill ?: Color.Black),
            )
        }
    return AgentMark(image.build(), paths.all { it.second == null })
}
