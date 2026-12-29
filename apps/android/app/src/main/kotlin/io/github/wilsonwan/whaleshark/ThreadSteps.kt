package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.PlanStep
import io.github.wilsonwan.whaleshark.protocol.StepState
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.cardCorner
import io.github.wilsonwan.whaleshark.theme.rowCorner

private val cardWidth = 560.dp
private const val CARD_SHARE = 0.6f
private val smallestCount = 6.sp

/** The steps of the thread whose own session is [row]. Every other session shows none. */
internal fun DirectorySnapshot.steps(row: SessionRow?): List<PlanStep> {
    val session = row?.session ?: return emptyList()
    val part = session.mission?.takeIf { session.parent == null }?.part ?: return emptyList()
    val listed = threadOf(session.mission?.id.orEmpty(), part)
    return if (listed == null || listed.session == row.id) session.plan else emptyList()
}

internal fun List<PlanStep>.counted() =
    "${count { it.state == StepState.DONE }} of $size ${if (size == 1) "step" else "steps"}"

private val StepState.words
    get() =
        when (this) {
            StepState.DONE -> "Done"
            StepState.DOING -> "In progress"
            StepState.TODO -> "To do"
        }

/**
 * How many of the [steps] are done, in the height of the line that it stands in. The area that
 * takes a press is as high as that of a button. Without [open] it cannot be pressed. Where the line
 * is too narrow for all of it, the words get smaller, so that none of them is cut.
 */
@Composable
internal fun StepsCount(steps: List<PlanStep>, open: (() -> Unit)?) {
    val colors = MaterialTheme.colorScheme
    val words = MaterialTheme.typography.bodySmall
    val line = words.lineHeight
    Row(
        Modifier.layout { content, constraints ->
                val placed = content.measure(constraints.copy(maxHeight = Constraints.Infinity))
                val height = line.roundToPx()
                layout(placed.width, height) {
                    placed.placeRelative(0, (height - placed.height) / 2)
                }
            }
            .clip(RoundedCornerShape(rowCorner))
            .then(
                if (open == null) Modifier
                else
                    Modifier.clickable(
                        onClickLabel = "Show the steps",
                        role = Role.Button,
                        onClick = open,
                    )
            )
            .testTag("thread-steps")
            .heightIn(min = touchTarget)
            .padding(horizontal = 6.dp),
        Arrangement.spacedBy(3.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            LineIcons.check,
            contentDescription = null,
            Modifier.size(12.dp),
            tint = colors.onSurfaceVariant,
        )
        Text(
            steps.counted(),
            color = colors.onSurfaceVariant,
            autoSize = TextAutoSize.StepBased(smallestCount, words.fontSize),
            maxLines = 1,
            softWrap = false,
            style = words,
        )
    }
}

/** The [steps] of the thread [title] on a card that lies over the top of the conversation. */
@Composable
internal fun StepsCard(
    title: String,
    steps: List<PlanStep>,
    still: Boolean,
    close: () -> Unit,
) {
    if (steps.isEmpty()) {
        LaunchedEffect(Unit) { close() }
        return
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val room = maxWidth
        val height = LocalWindowInfo.current.containerDpSize.height * CARD_SHARE
        Popup(
            Alignment.TopCenter,
            onDismissRequest = close,
            properties = PopupProperties(focusable = true),
        ) {
            CoverConversation()
            val look = LocalLookColors.current
            Surface(
                Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                    .widthIn(max = minOf(room - 24.dp, cardWidth))
                    .fillMaxWidth()
                    .heightIn(max = height)
                    .testTag("steps-card")
                    .semantics { paneTitle = "Steps" },
                RoundedCornerShape(cardCorner),
                look.box,
                MaterialTheme.colorScheme.onSurface,
                shadowElevation = 6.dp,
                border = BorderStroke(1.dp, look.boxLine),
            ) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f).padding(start = 16.dp, top = 10.dp)) {
                            Text(
                                remember(title) { revealHidden(title.oneLine()) },
                                Modifier.semantics { heading() },
                                inlineContent = marks,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.titleMedium,
                            )
                            Text(
                                steps.counted(),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                        IconAction(LineIcons.x, "Close", "close-steps", onClick = close)
                    }
                    Column(
                        Modifier.verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp)
                            .padding(top = 8.dp, bottom = 14.dp),
                        Arrangement.spacedBy(10.dp),
                    ) {
                        for (step in steps) Step(step, still)
                    }
                }
            }
        }
    }
}

@Composable
private fun Step(step: PlanStep, still: Boolean) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val isDone = step.state == StepState.DONE
    Row(
        Modifier.fillMaxWidth().testTag("step").semantics(mergeDescendants = true) {
            stateDescription = step.state.words
        },
        Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.padding(top = 2.dp).size(18.dp), Alignment.Center) {
            when (step.state) {
                StepState.DOING -> ThreadSign(ThreadState.WORKING, still, size = 18.dp)
                else ->
                    Icon(
                        if (isDone) LineIcons.check else LineIcons.circle,
                        contentDescription = null,
                        Modifier.size(18.dp),
                        tint = quiet,
                    )
            }
        }
        Text(
            remember(step.text) { revealHidden(step.text) },
            Modifier.weight(1f),
            color = if (isDone) quiet else MaterialTheme.colorScheme.onSurface,
            inlineContent = marks,
            textDecoration = if (isDone) TextDecoration.LineThrough else null,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
