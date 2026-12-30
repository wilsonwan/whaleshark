package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val signSize = 20.dp

private const val TURN = 1_200
private const val TURN_STEPS = 30
private const val DOTS = 10

private val turning =
    Movement(TURN, still = 0f) { time -> (time * TURN_STEPS / TURN) * (360f / TURN_STEPS) }

/** How a thread stands. The signs differ by shape, as not everybody sees the colours. */
@Composable
internal fun ThreadSign(
    state: ThreadState,
    still: Boolean,
    modifier: Modifier = Modifier,
    size: Dp = signSize,
) {
    val colors = LocalWhalesharkColors.current
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val sign = modifier.size(size)
    when (state) {
        ThreadState.WORKING -> Arc(colors[ColorTokens.statusWorking], still, sign)
        ThreadState.REVIEW ->
            Icon(
                LineIcons.gitPullRequest,
                contentDescription = null,
                sign,
                tint = colors[ColorTokens.githubOpen],
            )
        ThreadState.LANDING ->
            Icon(
                LineIcons.gitMerge,
                contentDescription = null,
                sign,
                tint = colors[ColorTokens.githubMerged],
            )
        ThreadState.WAITING -> {
            val amber = colors[ColorTokens.statusApprBadgeFg]
            Canvas(sign) {
                ring(amber)
                circle { corner, size ->
                    drawArc(amber, 90f, 180f, useCenter = true, corner, size)
                }
            }
        }
        ThreadState.IDLE ->
            Canvas(sign) {
                repeat(DOTS) { dot ->
                    rotate(dot * 360f / DOTS) {
                        drawCircle(quiet, line * DOT_SIZE, center - Offset(0f, radius))
                    }
                }
            }
        ThreadState.QUEUED,
        ThreadState.SUGGESTED -> Canvas(sign) { ring(quiet) }
        ThreadState.RESOLVED,
        ThreadState.IN_ARCHIVED_PROJECT,
        ThreadState.ARCHIVED ->
            Canvas(sign.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }) {
                drawCircle(quiet, radius + line / 2)
                val (width, height) = this.size
                val tick =
                    Path().apply {
                        moveTo(width * 0.32f, height * 0.52f)
                        lineTo(width * 0.45f, height * 0.65f)
                        lineTo(width * 0.69f, height * 0.38f)
                    }
                drawPath(
                    tick,
                    Color.Black,
                    style = Stroke(line, cap = StrokeCap.Round, join = StrokeJoin.Round),
                    blendMode = BlendMode.Clear,
                )
            }
    }
}

@Composable
private fun Arc(color: Color, still: Boolean, modifier: Modifier) {
    val turn = if (still) null else rememberMovement(turning)
    Canvas(modifier) {
        rotate(turn?.floatValue ?: turning.still) {
            circle { corner, size ->
                drawArc(
                    color,
                    -90f,
                    270f,
                    useCenter = false,
                    corner,
                    size,
                    style = Stroke(line, cap = StrokeCap.Round),
                )
            }
        }
    }
}

private const val DOT_SIZE = 0.6f

/** The width of a line and the circle of the line icons, which are drawn on a grid of 24. */
private val DrawScope.line
    get() = size.width / 12

private val DrawScope.radius
    get() = size.width * 0.375f

private fun DrawScope.ring(color: Color) = drawCircle(color, radius, style = Stroke(line))

private inline fun DrawScope.circle(draw: (corner: Offset, size: Size) -> Unit) =
    draw(center - Offset(radius, radius), Size(radius * 2, radius * 2))
