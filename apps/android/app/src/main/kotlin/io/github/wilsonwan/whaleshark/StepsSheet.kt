package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.TimelineItem

/** The steps of a run in order. A list at its end stays there while output comes in. */
@Composable
internal fun StepsSheet(row: ConversationRow, close: () -> Unit) {
    val list = rememberLazyListState()
    val steps by rememberUpdatedState(row.steps)
    val summary = remember(row.steps) { stepsSummary(row.steps) }
    Sheet(
        summary.title,
        close,
        under = { StepsHead(summary, Modifier.padding(start = 16.dp, top = 4.dp, end = 16.dp)) },
    ) {
        LazyColumn(
            Modifier.weight(1f, fill = false).testTag("steps-list"),
            list,
            PaddingValues(start = 20.dp, top = 8.dp, end = 20.dp, bottom = 20.dp),
        ) {
            itemsIndexed(row.steps, { _, step -> step.id }) { index, step ->
                Box(if (index < row.steps.lastIndex) Modifier.joined() else Modifier) {
                    StepRecord(step, step.id in row.waiting) {
                        if (!list.canScrollForward) list.requestScrollToItem(steps.size)
                    }
                }
            }
            item { Spacer(Modifier.height(0.dp)) }
        }
    }
}

@Composable
private fun Modifier.joined(): Modifier {
    val color = MaterialTheme.colorScheme.outlineVariant
    return drawBehind {
        val x =
            10.dp.toPx().let { if (layoutDirection == LayoutDirection.Ltr) it else size.width - it }
        val top = 38.dp.toPx()
        val end = size.height + 10.dp.toPx()
        if (end > top) drawLine(color, Offset(x, top), Offset(x, end), 2.dp.toPx(), StrokeCap.Round)
    }
}

/** What the turn changed, as the agent reported it, so that it stays after a commit. */
@Composable
internal fun ChangesSheet(edits: List<TimelineItem>, close: () -> Unit) {
    val title = remember(edits) { changedFiles(edits).title }
    Sheet(title, close) {
        Column(
            Modifier.weight(1f, fill = false)
                .testTag("changes-list")
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                Caption("Reported edits only. Commands may have changed other files.")
                for (item in edits) key(item.id) { item.edit?.let { ConversationDiff(it) } }
            }
        }
    }
}
