package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.delay

/** What the person and the agent write. */
internal val conversationText: TextStyle
    @Composable
    get() =
        MaterialTheme.typography.bodyLarge.copy(
            fontSize = 16.5.sp,
            lineHeight = 24.75.sp,
        )

internal val quietText: TextStyle
    @Composable @ReadOnlyComposable get() = MaterialTheme.typography.bodyMedium

/** Large text wraps, because what a line says would not fit on one. */
internal val lineLimit: Int
    @Composable get() = if (LocalDensity.current.fontScale > 1.3f) 4 else 1

/** A line that ends with a path loses its middle, so that the name of the file stays. */
@Composable
internal fun cutOf(endsWithPath: Boolean, lines: Int = lineLimit) =
    if (endsWithPath && lines == 1) TextOverflow.MiddleEllipsis else TextOverflow.Ellipsis

/**
 * One grey line between the messages, with an arrow when it [opens] what stands behind it. Without
 * [open] it only tells. [opened] is null when it opens something apart from the conversation.
 */
@Composable
internal fun QuietLine(
    text: String,
    tag: String,
    label: String = text,
    icon: ImageVector? = null,
    hidden: Boolean = true,
    opens: Boolean = true,
    problem: Boolean = false,
    endsWithPath: Boolean = false,
    opened: Boolean? = null,
    lines: Int = lineLimit,
    end: @Composable RowScope.() -> Unit = {},
    open: (() -> Unit)?,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val name = remember(label, hidden) { if (hidden) revealHidden(label).text else label }
    Row(
        Modifier.heightIn(min = touchTarget)
            .clip(MaterialTheme.shapes.small)
            .then(
                if (open == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = open)
            )
            .testTag(tag)
            .semantics(mergeDescendants = true) {
                contentDescription = name
                if (opened != null) stateDescription = opened.words
            },
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        if (icon != null) Icon(icon, contentDescription = null, Modifier.size(18.dp), tint = muted)
        Text(
            remember(text, hidden) { if (hidden) revealHidden(text) else AnnotatedString(text) },
            Modifier.weight(1f, fill = false),
            color = if (problem) MaterialTheme.colorScheme.error else muted,
            inlineContent = marks,
            maxLines = lines,
            overflow = cutOf(endsWithPath, lines),
            style = quietText,
        )
        end()
        if (opens && open != null) Arrow(opened == true)
    }
}

/** What a screen reader says of something that opens in its place. */
internal val Boolean.words
    get() = if (this) "Expanded" else "Collapsed"

@Composable
internal fun Arrow(opened: Boolean) =
    Icon(
        LineIcons.chevronRight,
        contentDescription = null,
        Modifier.size(16.dp).rotate(if (opened) 90f else 0f),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )

@Composable
internal fun StepsLine(steps: List<TimelineItem>, waiting: Set<String>, open: () -> Unit) {
    val folder = LocalSessionFolder.current.path
    val line = remember(steps, waiting, folder) { stepsLine(steps, waiting, folder) }
    QuietLine(
        line.title,
        "steps",
        line.name,
        problem = line.problem && line.end.isEmpty(),
        endsWithPath = line.endsWithPath,
        end = {
            if (line.end.isNotEmpty()) {
                Text("·", color = MaterialTheme.colorScheme.onSurfaceVariant, style = quietText)
                Text(
                    line.end,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 1,
                    softWrap = false,
                    style = quietText,
                )
            }
        },
        open = open,
    )
}

@Composable
internal fun TurnSteps(row: ConversationRow, open: () -> Unit) {
    val folder = LocalSessionFolder.current.path
    val failures = remember(row.steps) { row.failures }
    val failed =
        if (failures.isEmpty()) null
        else {
            val commands = failures.all { (it.content as ItemContent.ToolRun).tool is Tool.Command }
            howMany(failures.size, if (commands) "command" else "step") + " failed"
        }
    Column {
        for (step in row.steps) {
            val run = step.content as? ItemContent.ToolRun ?: continue
            val waits = step.id in row.waiting
            if (!run.failed && !waits) continue
            val line = run.line(waits, folder)
            QuietLine(
                listOf(line.title, line.end).filter(String::isNotEmpty).joinToString(" · "),
                "step-${step.id}",
                line.name,
                icon = if (run.failed) LineIcons.circleX else run.tool.icon,
                problem = run.failed,
                endsWithPath = line.endsWithPath,
                opens = false,
                open = open,
            )
        }
        if (!row.live)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                QuietLine("Show steps", "steps", open = open)
                if (failed != null)
                    Text(failed, color = MaterialTheme.colorScheme.error, style = quietText)
            }
    }
}

@Composable
internal fun ChangesLine(edits: List<TimelineItem>, open: () -> Unit) {
    if (edits.any { it.edit == null }) {
        QuietLine("Review changes", "changes", "Review changes", open = open)
        return
    }
    val changed = remember(edits) { changedFiles(edits) }
    val lines = changed.lines
    val label = listOfNotNull(changed.title, lines?.words()).joinToString()
    QuietLine(
        changed.title,
        "changes",
        label,
        end = {
            if (lines != null) ChangeCounts(lines)
        },
        open = open,
    )
}

@Composable
internal fun DayLine(day: LocalDate, zone: ZoneId) {
    val today = LocalDate.now(zone)
    val words =
        remember(day, today) {
            when (day) {
                today -> "Today"
                today.minusDays(1) -> "Yesterday"
                else -> DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).format(day)
            }
        }
    Text(
        words,
        Modifier.fillMaxWidth().padding(vertical = 12.dp).testTag("day").semantics { heading() },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        style = quietText,
    )
}

/** How long something has gone on, in whole seconds. */
internal fun elapsed(ms: Long): String {
    val seconds = ms.coerceAtLeast(0) / 1000
    val minutes = seconds / 60
    fun Long.padded() = toString().padStart(2, '0')
    return when {
        seconds < 60 -> "${seconds}s"
        minutes < 60 -> "${minutes}m ${(seconds % 60).padded()}s"
        else -> "${minutes / 60}h ${(minutes % 60).padded()}m"
    }
}

/** The clock of the server, in milliseconds since the epoch, as far as the phone knows it. */
internal val LocalServerNow = compositionLocalOf<() -> Long> { System::currentTimeMillis }

/** How long the step from [since] on has run. Nothing before it is long. */
@Composable
internal fun LongStepTime(since: Long, color: Color) {
    val now = LocalServerNow.current
    val passed by secondsPassed(now, since)
    if (passed >= LONG_STEP) Text(elapsed(passed), color = color, maxLines = 1, style = quietText)
}

@Composable
private fun secondsPassed(now: () -> Long, since: Long, stepSince: Long? = null): State<Long> {
    fun passed(): Long {
        val time = now()
        return stepSince?.let { time - it }?.takeIf { it >= LONG_STEP } ?: (time - since)
    }
    return produceState(passed(), now, since, stepSince) {
        while (true) {
            value = passed()
            delay(1000)
        }
    }
}

private const val SHIMMER_TIME = 1100
private const val SHIMMER_STEP = 33
private val shimmering =
    Movement(period = 3000, still = 1f) {
        minOf(it / SHIMMER_STEP * SHIMMER_STEP, SHIMMER_TIME) / SHIMMER_TIME.toFloat()
    }
private val linePulse = pulse(900, LinearOutSlowInEasing)

/**
 * Says what the agent does now. Its dot and its shimmer are all that moves by itself. With [watch]
 * it leads to the device that the agent may work on.
 */
@Composable
internal fun WorkingLine(
    working: Working,
    now: () -> Long = LocalServerNow.current,
    watch: (() -> Unit)? = null,
    open: (() -> Unit)?,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val dot = LocalWhalesharkColors.current[ColorTokens.statusWorking]
    val light = MaterialTheme.colorScheme.surfaceBright
    val passed by secondsPassed(now, working.since, working.stepSince)
    val pulse = rememberMovement(linePulse)
    val shimmer = rememberMovement(shimmering)
    Row(
        Modifier.heightIn(min = touchTarget)
            .then(
                if (open == null) Modifier
                else
                    Modifier.clip(MaterialTheme.shapes.small)
                        .clickable(
                            role = Role.Button,
                            onClickLabel = "Show the steps",
                            onClick = open,
                        )
            )
            .testTag("working")
            .semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        Box(
            Modifier.padding(horizontal = 4.dp)
                .size(9.dp)
                .graphicsLayer { alpha = pulse.floatValue }
                .background(dot, CircleShape)
        )
        Text(
            remember(working.words) { revealHidden(working.words) },
            Modifier.weight(1f, fill = false)
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithContent {
                    drawContent()
                    val way = shimmer.floatValue
                    if (way > 0 && way < 1) {
                        val band = 72.dp.toPx()
                        val x = -band + (size.width + 2 * band) * way
                        drawRect(
                            Brush.linearGradient(
                                listOf(
                                    light.copy(alpha = 0f),
                                    light.copy(alpha = 0.6f),
                                    light.copy(alpha = 0f),
                                ),
                                Offset(x - band, 0f),
                                Offset(x + band, 0f),
                            ),
                            blendMode = BlendMode.SrcAtop,
                        )
                    }
                },
            color = muted,
            inlineContent = marks,
            maxLines = if (working.compact) 1 else lineLimit,
            overflow = cutOf(working.endsWithPath),
            style = quietText,
        )
        Text(
            elapsed(passed),
            Modifier.testTag("worked"),
            color = muted,
            maxLines = 1,
            style = quietText,
        )
        if (watch != null)
            IconAction(
                LineIcons.smartphone,
                "Watch the device",
                "watch-device",
                tint = muted,
                onClick = watch,
            )
    }
}
