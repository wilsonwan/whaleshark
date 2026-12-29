package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/**
 * A mark without colours of its own is [tinted] with the colour of the text around it. The [plain]
 * one is the shape alone, for a colour that a person chose.
 */
class AgentMark(val image: ImageVector, val tinted: Boolean, val plain: ImageVector = image)

internal class RadialLayer(
    val x: Float,
    val y: Float,
    val radiusX: Float,
    val radiusY: Float,
    val rotation: Float,
    val radius: Float,
    val color: Color,
    val alphas: FloatArray,
)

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

internal fun gradientMark(
    id: String,
    size: Float,
    outline: String,
    vararg layers: RadialLayer,
): AgentMark {
    val image =
        ImageVector.Builder(id, 24.dp, 24.dp, viewportWidth = size, viewportHeight = size).apply {
            addGroup(clipPathData = addPathNodes(outline))
            for (layer in layers) {
                addGroup(
                    rotate = layer.rotation,
                    translationX = layer.x,
                    translationY = layer.y,
                    scaleX = layer.radiusX,
                    scaleY = layer.radiusY,
                )
                val stops =
                    layer.alphas
                        .mapIndexed { index, alpha ->
                            index.toFloat() / (layer.alphas.size - 1) to
                                layer.color.copy(alpha = alpha)
                        }
                        .toTypedArray()
                addPath(
                    addPathNodes(
                        "M-${layer.radius} -${layer.radius}H${layer.radius}V${layer.radius}H-${layer.radius}Z"
                    ),
                    fill =
                        Brush.radialGradient(
                            *stops,
                            center = Offset.Zero,
                            radius = layer.radius,
                        ),
                )
                clearGroup()
            }
            clearGroup()
        }
    return AgentMark(
        image.build(),
        tinted = false,
        plain = agentMark(id, size, outline to Color.Black).image,
    )
}
