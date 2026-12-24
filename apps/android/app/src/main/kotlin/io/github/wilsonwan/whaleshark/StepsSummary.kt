package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** What the head of the opened steps says. The line counts are null when some were left out. */
internal data class StepsSummary(val title: String, val failed: Int, val lines: LineCounts?)

private const val NAMED_KINDS = 2

internal fun howMany(count: Int, one: String, many: String = "${one}s") =
    if (count == 1) "1 $one" else "$count $many"

internal fun stepsSummary(steps: List<TimelineItem>): StepsSummary {
    val runs = steps.mapNotNull { it.content as? ItemContent.ToolRun }
    val kinds =
        runs
            .map { it.tool }
            .groupBy {
                when (it) {
                    is Tool.Command -> "command"
                    is Tool.Edit,
                    is Tool.Read -> "file"
                    is Tool.Search -> "search"
                    is Tool.Fetch -> "page"
                    is Tool.Other -> "tool"
                }
            }
            .map { (kind, tools) ->
                kind to if (kind == "file") filesOf(tools) else tools.size
            }
    val named = kinds.take(if (kinds.size == NAMED_KINDS + 1) kinds.size else NAMED_KINDS)
    val more = kinds.drop(named.size).sumOf { it.second }
    val title = buildList {
        named.mapTo(this) { (kind, count) ->
            if (kind == "search") howMany(count, kind, "searches") else howMany(count, kind)
        }
        if (more > 0) add("$more more")
    }
    val edits = steps.filter { it.edit != null }
    return StepsSummary(
        title.joinToString().ifEmpty { "Thinking" },
        runs.count { it.failed },
        if (edits.isEmpty()) null else changedFiles(edits).lines,
    )
}

private fun filesOf(tools: List<Tool>): Int {
    val named = tools.flatMap { tool ->
        when (tool) {
            is Tool.Edit -> tool.changes.map { it.path }
            is Tool.Read -> listOf(tool.path)
            else -> emptyList()
        }
    }
    return named.distinct().size +
        tools.filterIsInstance<Tool.Edit>().sumOf { it.changesOmitted }.toInt()
}

@Composable
internal fun StepsHead(summary: StepsSummary, modifier: Modifier = Modifier) {
    val lines = summary.lines?.takeIf { it.said() != null }
    if (summary.failed == 0 && lines == null) return
    val failed = "${summary.failed} failed".takeIf { summary.failed > 0 }
    val spoken = listOfNotNull(failed, lines?.words()).joinToString()
    Row(
        modifier.testTag("steps-summary").clearAndSetSemantics { contentDescription = spoken },
        Arrangement.spacedBy(12.dp),
    ) {
        if (failed != null)
            Text(
                failed,
                color = MaterialTheme.colorScheme.error,
                maxLines = 1,
                style = quietText,
            )
        if (lines != null) Row(horizontalArrangement = countGap) { ChangeCounts(lines) }
    }
}

internal val countGap = Arrangement.spacedBy(6.dp)

/** The added lines in green and the removed ones in red, each only when there are any. */
@Composable
internal fun ChangeCounts(lines: LineCounts, style: TextStyle = quietText) {
    val colors = LocalWhalesharkColors.current
    val leftToRight = style.copy(textDirection = TextDirection.Ltr)
    if (lines.added > 0)
        Text(
            "+${lines.added}",
            color = colors[ColorTokens.diffAddFg],
            maxLines = 1,
            style = leftToRight,
        )
    if (lines.removed > 0)
        Text(
            "−${lines.removed}",
            color = colors[ColorTokens.diffDelFg],
            maxLines = 1,
            style = leftToRight,
        )
}

private const val SMALL_EDIT = 8

/**
 * Whether it is worth its room without being asked for: it failed, or it is a few changed lines.
 */
internal val ItemContent.ToolRun.startsOpen: Boolean
    get() {
        if (failed) return true
        val edit = tool as? Tool.Edit ?: return false
        if (status != ToolStatus.DONE || edit.changesOmitted > 0) return false
        if (edit.changes.any { it.binary || it.linesOmitted > 0 || it.hunks == null }) return false
        val lines = edit.changes.sumOf { change -> change.hunks.orEmpty().sumOf { it.lines.size } }
        return lines in 1..SMALL_EDIT
    }
