package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlin.math.ceil
import kotlin.math.roundToInt

private const val MINUTE = 60_000.0
private const val HOUR_MINUTES = 60
private const val MOST_STEPS = 4

/** The most columns that each have room for a name. */
private const val MOST_NAMED = 8
private const val COLUMN_WIDTH = 0.7f

private val stepMinutes =
    listOf(1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 5760, 14_400)

private val columnMost = 36.dp
private val partGap = 2.dp
private val barCorner = 3.dp

internal val TurnPart.color: Color
    @Composable
    @ReadOnlyComposable
    get() =
        LocalWhalesharkColors.current[
                when (this) {
                    TurnPart.AGENT -> ColorTokens.timeAgent
                    TurnPart.TESTS -> ColorTokens.timeTests
                    TurnPart.TOOLS -> ColorTokens.timeTools
                    TurnPart.FIRST -> ColorTokens.timeFirst
                    TurnPart.PERSON -> ColorTokens.timePerson
                }]

@Composable private fun partColors() = TurnPart.entries.associateWith { it.color }

/** The lengths at the lines of a chart that reaches [highest], from 0 up to its top. */
internal fun axisLines(highest: Double): List<Double> {
    val hour = HOUR_MINUTES * MINUTE
    val step =
        stepMinutes.map { it * MINUTE }.find { highest / it <= MOST_STEPS }
            ?: (ceil(highest / MOST_STEPS / hour) * hour)
    return (0..ceil(highest / step).roundToInt()).map { it * step }
}

private fun DrawScope.stack(
    parts: PartTimes,
    colors: Map<TurnPart, Color>,
    middle: Float,
    width: Float,
    scale: Float,
) {
    val height = (parts.total * scale).toFloat()
    if (height <= 0f) return
    val corner = CornerRadius(4.dp.toPx())
    val whole =
        RoundRect(
            Rect(Offset(middle - width / 2, size.height - height), Size(width, height)),
            topLeft = corner,
            topRight = corner,
        )
    clipPath(Path().apply { addRoundRect(whole) }) {
        var bottom = size.height
        for (part in TurnPart.entries) {
            val length = ((parts[part] ?: continue) * scale).toFloat()
            val gap = partGap.toPx().coerceAtMost(length / 2)
            drawRect(
                colors.getValue(part),
                Offset(middle - width / 2, bottom - length + gap),
                Size(width, length - gap),
            )
            bottom -= length
        }
    }
}

/**
 * Where the time of the turns went, a stacked column for each hour or day. A pressed one tells its
 * own times in place of those of all.
 */
@Composable
internal fun TimeColumns(
    columns: List<TimeColumn>,
    range: ReportRange,
    words: DiagnosticsWords,
    side: Boolean,
    modifier: Modifier = Modifier,
) {
    var pressed by remember(range) { mutableStateOf<Long?>(null) }
    val hours = range == ReportRange.DAY
    val chosen = columns.find { it.start == pressed }
    val chart: @Composable (Modifier) -> Unit = { room ->
        ColumnChart(columns, hours, words, chosen, room) { start ->
            pressed = start.takeIf { it != pressed }
        }
    }
    val totals: @Composable (Modifier) -> Unit = { room ->
        Totals(
            chosen?.let { words.column(it.start, hours) }
                ?: if (range == ReportRange.UPDATE) range.label else "All ${range.label}",
            chosen?.parts ?: columns.map { it.parts }.added(),
            room,
        )
    }
    if (side)
        Row(modifier.fillMaxWidth(), Arrangement.spacedBy(28.dp), Alignment.CenterVertically) {
            chart(Modifier.weight(1.3f))
            totals(Modifier.weight(1f))
        }
    else
        Column(modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
            chart(Modifier.fillMaxWidth())
            totals(Modifier.fillMaxWidth())
        }
}

@Composable
private fun ColumnChart(
    columns: List<TimeColumn>,
    hours: Boolean,
    words: DiagnosticsWords,
    chosen: TimeColumn?,
    modifier: Modifier,
    press: (Long) -> Unit,
) {
    val colors = partColors()
    val guide = MaterialTheme.colorScheme.outlineVariant
    val mark = MaterialTheme.colorScheme.surfaceContainerHighest
    val lines = axisLines(columns.maxOf { it.parts.total }.coerceAtLeast(MINUTE))
    val top = lines.last()
    val every = ceil(columns.size / MOST_NAMED.toDouble()).toInt()
    Row(modifier) {
        Column(
            Modifier.height(168.dp).padding(end = 8.dp).clearAndSetSemantics {},
            Arrangement.SpaceBetween,
            Alignment.End,
        ) {
            for (line in lines.reversed()) Caption(if (line == 0.0) "0" else took(line))
        }
        Column(Modifier.weight(1f)) {
            Box(
                Modifier.fillMaxWidth()
                    .height(168.dp)
                    .draggable(rememberDraggableState {}, Orientation.Horizontal)
                    .testTag("time-chart")
            ) {
                Canvas(Modifier.matchParentSize().padding(vertical = 8.dp)) {
                    val room = size.width / columns.size
                    columns.forEachIndexed { index, column ->
                        if (column == chosen)
                            drawRect(mark, Offset(index * room, 0f), Size(room, size.height))
                    }
                    for (line in lines) {
                        val y = size.height * (1 - line / top).toFloat()
                        drawLine(guide, Offset(0f, y), Offset(size.width, y), 1f)
                    }
                    columns.forEachIndexed { index, column ->
                        stack(
                            column.parts,
                            colors,
                            (index + 0.5f) * room,
                            (room * COLUMN_WIDTH).coerceAtMost(columnMost.toPx()),
                            (size.height / top).toFloat(),
                        )
                    }
                }
                Row(Modifier.matchParentSize()) {
                    columns.forEachIndexed { index, column ->
                        val spoken = "${words.column(column.start, hours)}: ${column.parts.words()}"
                        Box(
                            Modifier.weight(1f)
                                .fillMaxHeight()
                                .testTag("time-column-$index")
                                .clickable(
                                    interactionSource = null,
                                    indication = null,
                                    role = Role.Button,
                                ) {
                                    press(column.start)
                                }
                                .semantics {
                                    contentDescription = spoken
                                    selected = column == chosen
                                }
                        )
                    }
                }
            }
            Row(Modifier.fillMaxWidth().clearAndSetSemantics {}) {
                columns.forEachIndexed { index, column ->
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        if ((columns.lastIndex - index) % every == 0)
                            Text(
                                words.shortColumn(
                                    column.start,
                                    hours,
                                    many = columns.size > MOST_NAMED,
                                ),
                                Modifier.wrapContentWidth(unbounded = true),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                softWrap = false,
                                style = MaterialTheme.typography.bodySmall,
                            )
                    }
                }
            }
        }
    }
}

@Composable
private fun Totals(title: String, parts: PartTimes, modifier: Modifier) {
    Column(modifier.testTag("time-totals"), Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(12.dp),
        ) {
            Text(title, Modifier.weight(1f), fontWeight = FontWeight.Medium)
            Text(took(parts.total), fontWeight = FontWeight.Medium)
        }
        for (part in TurnPart.entries) Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            Box(Modifier.size(10.dp).background(part.color, RoundedCornerShape(barCorner)))
            Text(
                part.label,
                Modifier.weight(1f),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
            Text(took(parts[part] ?: 0.0), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** How much of the height a line that stays at the usual time leaves free above it. */
private const val ROOM_OVER_USUAL = 1.6

/** The usual time in each column. Its last point is marked, as a warning with [warns]. */
@Composable
internal fun SmallLine(line: List<Double?>, usual: Double, warns: Boolean, modifier: Modifier) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    val end =
        if (warns) LocalWhalesharkColors.current[ColorTokens.highlightIcon]
        else MaterialTheme.colorScheme.onSurface
    Canvas(modifier) {
        val inset = 4.dp.toPx()
        val highest = maxOf(1.0, ROOM_OVER_USUAL * usual, line.maxOfOrNull { it ?: 0.0 } ?: 0.0)
        val points = line.mapIndexedNotNull { index, ms ->
            ms?.let {
                val across = index.toFloat() / line.lastIndex.coerceAtLeast(1)
                val up = (it / highest).toFloat()
                Offset(
                    inset + (size.width - 2 * inset) * across,
                    size.height - inset - (size.height - 2 * inset) * up,
                )
            }
        }
        val path = Path()
        points.forEachIndexed { index, point ->
            if (index == 0) path.moveTo(point.x, point.y) else path.lineTo(point.x, point.y)
        }
        drawPath(
            path,
            color,
            style = Stroke(1.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
        points.lastOrNull()?.let { drawCircle(end, 3.dp.toPx(), it) }
    }
}

/** The parts of a turn in one bar, which fills [share] of the width. */
@Composable
internal fun PartsBar(parts: PartTimes, share: Float, modifier: Modifier = Modifier) {
    val colors = partColors()
    Canvas(modifier.fillMaxWidth().height(8.dp)) {
        val whole = Size(size.width * share, size.height)
        val shape =
            Path().apply {
                addRoundRect(RoundRect(Rect(Offset.Zero, whole), CornerRadius(barCorner.toPx())))
            }
        clipPath(shape) {
            var left = 0f
            for (part in TurnPart.entries) {
                val length = ((parts[part] ?: continue) / parts.total).toFloat() * whole.width
                val gap = partGap.toPx().coerceAtMost(length / 2)
                drawRect(
                    colors.getValue(part),
                    Offset(left, 0f),
                    Size(length - gap, size.height),
                )
                left += length
            }
        }
    }
}

/** When a step of a turn ran, on the time line of the whole turn. */
@Composable
internal fun StepBars(step: TurnStep, turn: Double, modifier: Modifier) {
    val color = step.part.color
    Canvas(modifier.height(8.dp)) {
        val scale = (size.width / turn.coerceAtLeast(1.0)).toFloat()
        val least = 2.dp.toPx()
        for ((from, to) in step.bars) {
            val width = ((to - from) * scale).toFloat().coerceAtLeast(least)
            val left = (from * scale).toFloat().coerceAtMost(size.width - width)
            drawRoundRect(
                color,
                Offset(left, 0f),
                Size(width, size.height),
                CornerRadius(least.coerceAtMost(width / 2)),
            )
        }
    }
}
