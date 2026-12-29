package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

private val columnWidth = 78.dp
private val itemWidth = 66.dp
private val itemHeight = 62.dp
private val namePadding = 1.dp
private val itemShape = RoundedCornerShape(16.dp)
private val logoSize = 22.dp
private const val STARRED_NAME = "Starred"
private const val BLOCKED_ALPHA = 0.6f

private val shortNames =
    mapOf(
        "claudecode" to "Claude",
        "codex" to "Codex",
        "opencode" to "OpenCode",
        "pi" to "Pi",
        "copilot" to "Copilot",
        "grok" to "Grok",
    )

/** The starred models and each agent, of which the list beside it shows the [listed] one. */
@Composable
internal fun AgentColumn(choices: AgentChoices, listed: String?, browse: (String) -> Unit) {
    val scroll = rememberScrollState()
    val named = namedWidth()
    val width = named ?: itemWidth
    Column(
        Modifier.width(columnWidth)
            .fillMaxHeight()
            .verticalScroll(scroll)
            .selectableGroup()
            .testTag("agents")
            .padding(bottom = 16.dp),
        Arrangement.spacedBy(2.dp),
        Alignment.CenterHorizontally,
    ) {
        if (choices.stars != null)
            AgentItem(
                STARRED_NAME,
                STARRED_NAME.takeIf { named != null },
                "agent-starred",
                listed == STARRED,
                null,
                width,
                scroll,
                { browse(STARRED) },
            ) {
                StarMark(filled = false, Modifier.size(logoSize))
            }
        for (agent in choices.offered) {
            val name = revealHidden(agent.displayName.oneLine()).text
            AgentItem(
                name,
                (shortNames[agent.id]?.takeIf { agent.usualName == null } ?: name).takeIf {
                    named != null
                },
                "agent-${agent.id}",
                agent.id == listed,
                agent.reason.takeUnless { agent.state == AgentState.READY },
                width,
                scroll,
                { browse(agent.id) },
            ) {
                AgentIcon(agent.id, size = logoSize)
            }
        }
    }
}

@Composable
private fun nameStyle(weight: FontWeight) =
    MaterialTheme.typography.labelMedium.copy(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = weight,
    )

/**
 * How wide an item is with the longest short name at the text size of the phone, or null where that
 * is wider than the column, so that all names show or none.
 */
@Composable
private fun namedWidth(): Dp? {
    val measurer = rememberTextMeasurer()
    val style = nameStyle(FontWeight.Medium)
    val density = LocalDensity.current
    return remember(measurer, style, density) {
        val longest =
            (shortNames.values + STARRED_NAME).maxOf { measurer.measure(it, style).size.width }
        val width = with(density) { longest.toDp() } + namePadding * 2
        width.takeIf { it <= columnWidth }?.coerceAtLeast(itemWidth)
    }
}

@Composable
private fun AgentItem(
    label: String,
    name: String?,
    tag: String,
    selected: Boolean,
    problem: String?,
    width: Dp,
    scroll: ScrollState,
    choose: () -> Unit,
    mark: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val place = remember { BringIntoViewRequester() }
    LaunchedEffect(selected, scroll.viewportSize) { if (selected) place.bringIntoView() }
    Column(
        Modifier.bringIntoViewRequester(place)
            .width(width)
            .clip(itemShape)
            .background(if (selected) LocalLookColors.current.quiet else Color.Transparent)
            .selectable(selected, role = Role.RadioButton, onClick = choose)
            .testTag(tag)
            .semantics {
                contentDescription = label
                if (problem != null) stateDescription = problem
            }
            .heightIn(min = itemHeight)
            .padding(horizontal = namePadding, vertical = 8.dp)
            .alpha(if (problem == null) 1f else BLOCKED_ALPHA),
        Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        CompositionLocalProvider(
            LocalContentColor provides if (selected) colors.onSurface else colors.onSurfaceVariant
        ) {
            mark()
            if (name != null)
                Text(
                    name,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = nameStyle(if (selected) FontWeight.Medium else FontWeight.Normal),
                )
        }
    }
}
