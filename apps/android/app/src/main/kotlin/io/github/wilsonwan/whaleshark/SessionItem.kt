package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private const val STALE_ALPHA = 0.6f

/** A connection as the lists of sessions show it. */
internal data class HomeSource(
    val id: String,
    val name: String,
    val icon: MachineIcon,
    val state: MachineState?,
    val directory: DirectorySnapshot,
    val sessions: MachineSessions? = null,
    val trouble: Trouble? = null,
) {
    val connected
        get() = state as? MachineState.Connected
}

private fun SessionState.icon(): ImageVector? =
    when (this) {
        SessionState.NEEDS_YOU -> LineIcons.needsYou
        SessionState.DONE -> LineIcons.circleCheck
        SessionState.ERROR -> LineIcons.circleAlert
        SessionState.STOPPED -> LineIcons.square
        SessionState.IDLE,
        SessionState.WORKING -> null
    }

@Composable
internal fun StateMark(state: SessionState, color: Color) {
    if (state != SessionState.WORKING) {
        state.icon()?.let {
            Icon(it, contentDescription = null, Modifier.size(14.dp), tint = color)
        }
        return
    }
    if (ValueAnimator.areAnimatorsEnabled())
        CircularProgressIndicator(Modifier.size(12.dp), color = color, strokeWidth = 2.dp)
    else
        CircularProgressIndicator(
            progress = { 0.75f },
            modifier = Modifier.size(12.dp),
            color = color,
            strokeWidth = 2.dp,
        )
}

@Composable
internal fun SessionItem(
    row: SessionRow,
    source: HomeSource,
    now: Long,
    selected: Boolean,
    showConnection: Boolean,
    open: (String) -> Unit,
) {
    val machine = source.sessions
    val connection = source.connected
    val epoch = source.directory.cursor?.epoch
    val stale = source.trouble != null && connection == null
    val colors = MaterialTheme.colorScheme
    val tokens = LocalWhalesharkColors.current
    val section = row.session.section(now)
    val agent = row.agentName(machine?.agents)
    Surface(
        color =
            when {
                selected -> colors.secondaryContainer
                section == Section.NEEDS_YOU && !stale -> tokens[ColorTokens.statusApprBg]
                else -> Color.Transparent
            }
    ) {
        var expanded by remember(machine, epoch, section, connection) { mutableStateOf(false) }
        val busy = machine?.rowActions?.busy(row.id) == true
        val watch =
            if (machine == null) row.session.pullRequest?.watch else machine.watching.rowWatch(row)
        val rowFocus = remember { FocusRequester() }
        val moreFocus = remember { FocusRequester() }
        var origin by remember { mutableStateOf<FocusRequester?>(null) }
        fun more(source: FocusRequester) {
            if (!busy) {
                origin = source
                expanded = true
            }
        }
        LaunchedEffect(expanded) {
            if (!expanded) {
                origin?.requestFocus()
                origin = null
            }
        }
        val label = buildString {
            append(row.label(agent, watch?.state))
            if (showConnection) append(", on ${source.name}")
            if (stale) append(", not up to date")
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f)
                    .heightIn(min = 64.dp)
                    .testTag("session-${row.id}")
                    .focusRequester(rowFocus)
                    .combinedClickable(
                        onLongClickLabel = "More actions",
                        onLongClick = { more(rowFocus) },
                        onClick = { open(row.id) },
                    )
                    .semantics { this.selected = selected }
                    .clearAndSetSemantics { contentDescription = label }
                    .alpha(if (stale) STALE_ALPHA else 1f)
                    .padding(start = 16.dp, top = 10.dp, bottom = 10.dp),
                Arrangement.spacedBy(12.dp),
            ) {
                AgentIcon(row.session.agent, 22.dp, Modifier.padding(top = 1.dp))
                Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                    Headline(row, now)
                    Facts(row, source, showConnection, stale)
                    if (row.background != null)
                        Text(
                            remember(row.background) { revealHidden(row.background) },
                            inlineContent = marks,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.onSurfaceVariant,
                        )
                }
            }
            IconAction(
                LineIcons.ellipsisVertical,
                "More actions for ${row.isolatedTitle}",
                "more-${row.id}",
                Modifier.focusRequester(moreFocus),
                enabled = !busy,
                tint = colors.onSurfaceVariant,
            ) {
                more(moreFocus)
            }
        }
        if (expanded) {
            val target = remember {
                if (machine != null && connection != null && epoch != null)
                    RowTarget(machine, connection, epoch, row, section)
                else null
            }
            RowMenu(row, section, source.name, target) { expanded = false }
        }
    }
}

@Composable
private fun Headline(row: SessionRow, now: Long) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        if (row.session.pinnedAt != null)
            Icon(
                LineIcons.pin,
                contentDescription = null,
                Modifier.size(14.dp),
                tint = colors.onSurfaceVariant,
            )
        Text(
            row.title,
            Modifier.weight(1f),
            fontWeight = if (row.session.unread) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyLarge,
        )
        if (row.session.unread) Box(Modifier.size(8.dp).background(colors.primary, CircleShape))
        Text(
            ago(row.at, now),
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.labelMedium,
        )
    }
}

@Composable
private fun Facts(row: SessionRow, source: HomeSource, showConnection: Boolean, stale: Boolean) {
    val colors = MaterialTheme.colorScheme
    val state =
        if (stale) colors.onSurfaceVariant else LocalWhalesharkColors.current[row.status.color]
    ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier, Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
                if (!stale) StateMark(row.session.state, state)
                Text(if (stale) "Was: ${row.status.words}" else row.status.words, color = state)
            }
            Fact(row.project)
            if (showConnection) Fact(source.name) { ConnectionIcon(source.icon) }
            row.session.pullRequest?.let { pull ->
                Fact("#${pull.number}") {
                    Icon(LineIcons.gitPullRequest, contentDescription = null, Modifier.size(14.dp))
                }
            }
        }
    }
}

@Composable
private fun Fact(text: String, icon: (@Composable () -> Unit)? = null) {
    CompositionLocalProvider(
        LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant
    ) {
        Row(Modifier, Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            icon?.invoke()
            Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
internal fun RowFailure(actions: RowActions?) {
    val message = actions?.failure ?: return
    Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            message,
            Modifier.weight(1f)
                .heightIn(max = 88.dp)
                .verticalScroll(rememberScrollState())
                .semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.error,
        )
        IconAction(LineIcons.x, "Dismiss", "dismiss-row-failure", onClick = actions::dismissFailure)
    }
}
