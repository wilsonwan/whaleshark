package io.github.wilsonwan.whaleshark

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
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
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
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
        SessionState.WORKING -> LineIcons.circlePlay
        SessionState.IDLE -> null
    }

/** The still mark of work under way, in place of a spinner. */
@Composable
internal fun RunningMark(modifier: Modifier = Modifier, size: Dp = 18.dp) =
    Icon(
        LineIcons.circlePlay,
        contentDescription = null,
        modifier.size(size),
        tint = LocalWhalesharkColors.current[ColorTokens.statusWorking],
    )

@Composable
internal fun StateMark(state: SessionState, color: Color) {
    state.icon()?.let { Icon(it, contentDescription = null, Modifier.size(14.dp), tint = color) }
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
    val section = row.session.section(now)
    val agent = row.agentName(machine?.agents)
    val background by
        animateColorAsState(
            if (selected) colors.secondaryContainer else colors.secondaryContainer.copy(alpha = 0f),
            tween(150),
        )
    Surface(color = background) {
        var expanded by remember(machine, epoch, section, connection) { mutableStateOf(false) }
        val busy = machine?.rowActions?.busy(row.id) == true
        val watch =
            if (machine == null) row.session.pullRequest?.watch else machine.watching.rowWatch(row)
        val focus = remember { FocusRequester() }
        var opened by remember { mutableStateOf(false) }
        fun more() {
            if (!busy) {
                opened = true
                expanded = true
            }
        }
        LaunchedEffect(expanded) {
            if (!expanded && opened) {
                focus.requestFocus()
                opened = false
            }
        }
        val label = buildString {
            append(row.label(agent, watch?.state))
            if (showConnection) append(", on ${source.name}")
            if (stale) append(", not up to date")
        }
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = 60.dp)
                .testTag("session-${row.id}")
                .focusRequester(focus)
                .combinedClickable(
                    onLongClickLabel = "More actions",
                    onLongClick = ::more,
                    onClick = { open(row.id) },
                )
                .semantics { this.selected = selected }
                .clearAndSetSemantics {
                    contentDescription = label
                    if (!busy)
                        customActions =
                            listOf(
                                CustomAccessibilityAction("More actions") {
                                    more()
                                    true
                                }
                            )
                }
                .alpha(if (stale) STALE_ALPHA else 1f)
                .padding(horizontal = 20.dp, vertical = 9.dp),
            Arrangement.spacedBy(13.dp),
        ) {
            if (LocalSessionIcon.current.value == SessionIcon.PROJECT)
                ProjectMark(
                    machine,
                    row.session.project,
                    row.project,
                    Modifier.padding(top = 3.dp),
                )
            else
                Box(
                    Modifier.padding(top = 3.dp).size(34.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    AgentIcon(row.session.agent, size = 24.dp)
                }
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
    val color =
        if (stale) colors.onSurfaceVariant else LocalWhalesharkColors.current[row.status.color]
    ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
        Row(Modifier, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    if (showConnection) {
                        ConnectionIcon(source.icon)
                        Spacer(Modifier.width(5.dp))
                        Fact(source.name, Modifier.weight(1f, fill = false))
                        Text(" · ")
                    }
                    Fact(row.project, Modifier.weight(1f, fill = false))
                }
            }
            val waiting = !stale && row.session.state == SessionState.NEEDS_YOU
            Row(
                if (waiting)
                    Modifier.background(
                            LocalWhalesharkColors.current[ColorTokens.statusApprBadgeBg],
                            CircleShape,
                        )
                        .padding(horizontal = 7.dp, vertical = 2.dp)
                else Modifier,
                Arrangement.spacedBy(5.dp),
                Alignment.CenterVertically,
            ) {
                if (!stale) StateMark(row.session.state, color)
                Text(
                    if (stale) "Was: ${row.status.short}" else row.status.short,
                    color = color,
                    style =
                        if (waiting) MaterialTheme.typography.labelMedium
                        else LocalTextStyle.current,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun Fact(text: String, modifier: Modifier) =
    Text(text, modifier, maxLines = 1, overflow = TextOverflow.Ellipsis)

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
