package io.github.wilsonwan.whaleshark

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.FoundPlace
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.UNTIL_WOKEN
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlinx.coroutines.delay

internal const val STALE_ALPHA = 0.6f

/** A connection as the lists of sessions show it. */
internal data class HomeSource(
    val id: String,
    val name: String,
    val icon: MachineIcon,
    val state: MachineState?,
    val directory: DirectorySnapshot,
    val sessions: MachineSessions? = null,
    val trouble: Trouble? = null,
    /** Whether the server is put on the computer now, which the page says by itself. */
    val installs: Boolean = false,
    /** The id of the server for life, once it is known. */
    val computer: String? = null,
) {
    val connected
        get() = state as? MachineState.Connected

    /** Whether the sessions are those of the last time, because the server sent none yet. */
    val last
        get() = directory.cursor == null && directory.entities.isNotEmpty()

    val away
        get() = trouble != null && (connected == null || last)
}

@Composable
internal fun HomeSource.hasDraft(session: String?, project: String? = null): Boolean {
    val machine = sessions ?: return false
    val writing by
        remember(machine, session, project) {
            val key = DraftKey(machine.machineId, session)
            derivedStateOf {
                machine.drafts.unsentText(key) != null &&
                    (project == null || machine.drafts.origin(key)?.project == project)
            }
        }
    return writing
}

internal val HomeSource.draftRowKey
    get() = "draft-$id"

private fun draftLine(text: String) = noticeText(hideKeys(text), 200)

@Composable
internal fun StartDraftItem(source: HomeSource, several: Boolean, open: () -> Unit) {
    val machine = source.sessions ?: return
    val key = DraftKey(machine.machineId, null)
    val text = machine.drafts.unsentText(key) ?: return
    val title =
        remember(text) {
            draftLine(text.lineSequence().first { it.isNotBlank() }.trim())
        }
    val folder =
        machine.drafts.origin(key)?.project?.let {
            if (it == NO_FOLDER) "No folder" else source.directory.project(it)?.name
        }
    val computer = source.name.takeIf { several }
    val detail =
        remember(folder, computer) {
            listOfNotNull("Draft", folder, computer).joinToString(" · ", transform = ::draftLine)
        }
    RowText(
        title,
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .testTag(source.draftRowKey)
            .clickable(role = Role.Button, onClickLabel = "Open draft", onClick = open)
            .heightIn(min = 64.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        detail = detail,
        titleLines = rowLines(),
        detailLines = rowLines(),
    )
}

private val indent = 24.dp

/** The still mark of work under way, in place of a spinner. */
@Composable
internal fun RunningMark(modifier: Modifier = Modifier, size: Dp = 18.dp) =
    Icon(
        LineIcons.circlePlay,
        contentDescription = null,
        modifier.size(size),
        tint = LocalWhalesharkColors.current[ColorTokens.statusWorking],
    )

internal class RowMenu(
    source: HomeSource,
    val original: SessionRow,
    val section: Section,
    val target: RowTarget?,
    val start: MenuStep,
    val selection: SessionSelection? = null,
) {
    val computer = source.id
    val machine = source.sessions
    val connection = source.connected
    val epoch = source.directory.cursor?.epoch
    var step by mutableStateOf(start)
}

@Composable
internal fun rowMenu(
    sources: List<HomeSource>,
    now: Long? = null,
    floating: FloatingPlace? = LocalFloatingPlace.current,
    openPlace: (String, SessionRow, SessionView) -> Unit,
): MutableState<RowMenu?> {
    val menu = retain { mutableStateOf<RowMenu?>(null) }
    var arranging by remember { mutableStateOf<RowMenu?>(null) }
    arranging?.let {
        ArrangeSessions(sources, now ?: sessionClock(sources), it.selection?.result) {
            arranging = null
        }
    }
    val active = menu.value ?: return menu
    val source = sources.find { it.id == active.computer }
    val directory = source?.directory
    val row =
        directory?.session(active.original.id)?.let(directory::sessionRow)
            ?: active.original.takeIf { active.section == Section.ARCHIVED }
    val section = row?.session?.section(now ?: sessionClock(sources))
    if (
        source == null ||
            source.sessions !== active.machine ||
            (source.connected !== active.connection && active.step != MenuStep.PROJECT) ||
            directory?.cursor?.epoch != active.epoch ||
            row == null ||
            section == null ||
            (active.step == MenuStep.DELETE &&
                (row.session.archivedAt != active.original.session.archivedAt ||
                    row.session.title != active.original.session.title)) ||
            (section != active.section && active.step != MenuStep.RENAME)
    ) {
        SideEffect { menu.value = null }
        return menu
    }
    val target =
        active.target?.let {
            if (it.section == section) it
            else RowTarget(it.machine, it.connection, it.epoch, it.row, section)
        }
    CompositionLocalProvider(LocalFloatingPlace provides floating) {
        SessionMenu(
            row,
            section,
            source.name,
            source.sessions,
            target,
            { openPlace(source.id, row, it) },
            active.step,
            { active.step = it },
            start = active.start,
            arrange =
                if (source.id in sources.pinOrder(emptyList()).servers && target != null)
                    ({ arranging = active })
                else null,
            select =
                active.selection?.let { selection ->
                    { selection.toggle(SessionAt(source.id, row.id), target) }
                },
        ) {
            menu.value = null
        }
    }
    return menu
}

@Composable
internal fun SessionItem(
    row: SessionRow,
    source: HomeSource,
    now: Long,
    selected: Boolean,
    showConnection: Boolean,
    menu: MutableState<RowMenu?>,
    found: FoundPlace? = null,
    swipes: Swipes? = null,
    showProject: Boolean = true,
    /** The title of the session of another computer that the row stands below. */
    starter: String? = null,
    reason: String? = null,
    fromArchive: Boolean = false,
    /** The number of the key that opens it, shown in place of the time. */
    number: Int? = null,
    leading: (@Composable () -> Unit)? = null,
    selection: SessionSelection? = null,
    open: (String) -> Unit,
) {
    val machine = source.sessions
    val draft = source.hasDraft(row.id)
    val connection = source.connected.takeUnless { source.last }
    val at = SessionAt(source.id, row.id)
    val selecting = selection?.selecting == true
    val checked = selection?.contains(at) == true
    val away = source.away
    val stale = source.last || away
    val colors = MaterialTheme.colorScheme
    val section = row.session.section(now)
    val agent = row.agentName(machine?.agents)
    val background by
        animateColorAsState(
            when {
                checked -> colors.secondaryContainer
                selected && !selecting -> colors.surfaceBright
                else -> colors.surfaceBright.copy(alpha = 0f)
            },
            tween(150),
        )
    val busy = machine?.rowActions?.busy(row.id) == true || selection?.busy == true
    val target = { source.target(row, now, fromArchive) }
    val offline =
        if (connection == null && !fromArchive) machine?.listChanges?.target(row) else null
    val sides =
        remember(row.session, row.run, section, offline?.choices) {
            swipeSides(offline?.choices ?: row.choices(section), row.session.running)
        }
    val swipe = swipes != null && (connection != null || offline != null && sides.any)
    val phone = LocalPhoneSettings.current
    fun act(action: RowAction, finished: (Boolean) -> Unit) {
        val on = target()
        if (action == RowAction.SNOOZE) {
            menu.value = RowMenu(source, row, section, on, MenuStep.SNOOZE)
        } else if (
            action == RowAction.ARCHIVE && phone.askArchive && on?.archiveWarning() != null
        ) {
            finished(false)
            menu.value = RowMenu(source, row, section, on, MenuStep.ARCHIVE)
        } else if (on == null && offline != null && machine != null)
            machine.listChanges.choose(offline, action, finished = finished)
        else if (on == null) finished(false)
        else on.machine.rowActions.choose(on, action, finished = finished)
    }
    val item: @Composable ((() -> Unit) -> Unit) -> Unit = { openedOr ->
        Surface(
            Modifier.padding(start = if (starter == null) 8.dp else 8.dp + indent, end = 8.dp),
            RoundedCornerShape(rowCorner),
            background,
            colors.onSurface,
        ) {
            val watch =
                if (machine == null) row.session.pullRequest?.watch
                else machine.watching.rowWatch(row)
            val focus = remember { FocusRequester() }
            var opened by remember { mutableStateOf(false) }
            fun more() {
                if (!busy && !selecting) {
                    opened = true
                    menu.value = RowMenu(source, row, section, target(), MenuStep.MAIN, selection)
                }
            }
            LaunchedEffect(opened && menu.value == null) {
                if (opened && menu.value == null) {
                    focus.requestFocus()
                    opened = false
                }
            }
            val watched = isWatched(at)
            val until = row.session.snoozedUntil.takeIf { section == Section.SNOOZED }
            val wake = "Until you wake it".takeIf { until == UNTIL_WOKEN }
            val wakeDescription = wake ?: until?.let { "Until ${rememberTimeWords().day(it, now)}" }
            val move =
                (if (machine == null) row.session.move
                    else machine.moving.visible(row.id, row.session.move))
                    ?.listWords()
                    ?: machine?.moving?.failure(row.id)?.let {
                        if (it.replyLost) "Not sure it arrived" else "Move failed"
                    }
            val missing = machine?.recoveryFor(row.id)?.missing == true
            val label = buildString {
                if (machine?.listChanges?.pending(row.id) == true) append("Change waiting, ")
                if (missing) append("Folder missing, ")
                if (move != null) append("$move, ")
                if (wakeDescription != null) append("$wakeDescription, ")
                if (draft) append("Draft, ")
                append(row.label(agent, watch?.state, showProject))
                if (showConnection && !away) append(", on ${source.name}")
                if (starter != null) append(", started by $starter")
                if (reason != null) append(", ${revealHidden(reason).text}")
                if (watched) append(", a guest watches now")
                if (found != null)
                    append(", ${revealHidden(found.line.joinToString("") { it.text }).text}")
                if (away) append(", ${source.name} is not connected")
                else if (stale) append(", not up to date")
            }
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 64.dp)
                    .testTag(if (found == null) "session-${row.id}" else "inside-${row.id}")
                    .focusRequester(focus)
                    .combinedClickable(
                        role = if (selecting) Role.Checkbox else null,
                        onClickLabel =
                            if (!selecting) null else if (checked) "Deselect" else "Select",
                        onLongClickLabel = if (selecting) null else "More actions",
                        onLongClick = if (selecting) null else ::more,
                        onClick = {
                            if (selecting) selection.toggle(at, target())
                            else openedOr { open(row.id) }
                        },
                    )
                    .semantics {
                        if (selecting) toggleableState = ToggleableState(checked)
                        else this.selected = selected
                    }
                    .clearAndSetSemantics {
                        contentDescription = label
                        if (!busy && !selecting)
                            customActions = buildList {
                                if (swipe)
                                    for (action in listOfNotNull(sides.start) + sides.end) add(
                                        CustomAccessibilityAction(action.label) {
                                            act(action) {}
                                            true
                                        }
                                    )
                                add(
                                    CustomAccessibilityAction("More actions") {
                                        more()
                                        true
                                    }
                                )
                            }
                    }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                Arrangement.spacedBy(16.dp),
                Alignment.CenterVertically,
            ) {
                if (selecting)
                    Icon(
                        if (checked) LineIcons.circleCheck else LineIcons.circle,
                        contentDescription = null,
                        Modifier.size(24.dp),
                        tint = if (checked) colors.primary else colors.onSurfaceVariant,
                    )
                else leading?.invoke()
                Column(Modifier.weight(1f)) {
                    if (move != null) Text(move, style = MaterialTheme.typography.bodyMedium)
                    if (missing)
                        Text(
                            "Folder missing",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    Headline(
                        row,
                        wake ?: ago(found?.time ?: row.at, now),
                        stale,
                        watched,
                        number,
                        selecting,
                    )
                    row.comparisonLabel?.let {
                        Text(revealHidden(it).text, style = MaterialTheme.typography.bodySmall)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Sentence(
                            row,
                            listOfNotNull(
                                "Draft".takeIf { draft },
                                reason?.let { revealHidden(it).text },
                                row.belongs,
                                source.name.takeIf { showConnection && !away },
                                row.project.takeIf { showProject && reason != row.project },
                            ),
                            found,
                            maxLines =
                                if (draft && found == null && row.mark == RowMark.NEEDS_YOU)
                                    maxOf(2, rowLines())
                                else rowLines(),
                            modifier = Modifier.weight(1f),
                        )
                        if (away) AwayMark(source.name)
                    }
                }
            }
        }
    }
    if (selecting || selection?.busy == true || swipes == null || !swipe) item { it() }
    else
        SwipeRow(
            swipes,
            Triple(source.id, row.id, found != null),
            sides,
            { action, finished -> act(action, finished) },
            item,
        )
}

@Composable
private fun Headline(
    row: SessionRow,
    time: String,
    stale: Boolean,
    watched: Boolean,
    number: Int?,
    selecting: Boolean,
) {
    val colors = MaterialTheme.colorScheme
    val calls = row.session.state == SessionState.NEEDS_YOU || row.session.unread
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (row.session.neverAutoArchive)
            Icon(
                LineIcons.shield,
                contentDescription = "Never archive automatically",
                Modifier.padding(end = 6.dp).size(14.dp).testTag("row-archive-exempt"),
                tint = colors.onSurfaceVariant,
            )
        if (!selecting && row.session.pinnedAt != null)
            Icon(
                LineIcons.pin,
                contentDescription = null,
                Modifier.padding(end = 6.dp).size(14.dp).testTag("row-pin"),
                tint = colors.onSurfaceVariant,
            )
        Text(
            row.title,
            Modifier.weight(1f),
            fontWeight = if (calls) FontWeight.Medium else FontWeight.Normal,
            maxLines = rowLines(),
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyLarge,
        )
        if (watched) WatchedMark(Modifier.padding(start = 12.dp))
        row.linked
            ?.takeUnless { it.issuesOnly }
            ?.let { PullMark(it, Modifier.padding(start = 12.dp)) }
        Box(Modifier.padding(start = 12.dp)) {
            EndMark(row.mark, time, stale, Modifier.alpha(if (number == null) 1f else 0f))
            if (number != null)
                PlaceNumber(
                    number,
                    Modifier.matchParentSize()
                        .wrapContentSize(Alignment.CenterEnd, unbounded = true),
                )
        }
    }
}

@Composable
private fun PlaceNumber(number: Int, modifier: Modifier) {
    Surface(
        modifier.testTag("row-place"),
        RoundedCornerShape(4.dp),
        MaterialTheme.colorScheme.surfaceContainerHighest,
        MaterialTheme.colorScheme.onSurfaceVariant,
    ) {
        Text(
            "$number",
            Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

/** The pull requests of a session, on its row, with their count when there are several. */
@Composable
internal fun PullMark(linked: Linked, modifier: Modifier = Modifier) {
    val tint = linked.tone.color()
    Row(modifier, Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Icon(
            linked.icon,
            contentDescription = null,
            Modifier.size(16.dp).testTag("row-pull"),
            tint = tint,
        )
        if (linked.count > 1)
            Text(
                "${linked.count}",
                Modifier.testTag("row-pulls"),
                color = tint,
                style = MaterialTheme.typography.bodySmall,
            )
    }
}

@Composable
private fun EndMark(mark: RowMark, time: String, still: Boolean, modifier: Modifier) {
    val colors = LocalWhalesharkColors.current
    when (mark) {
        RowMark.TIME ->
            Text(
                time,
                modifier,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
        RowMark.NEEDS_YOU -> Dot(colors[ColorTokens.highlightIcon], modifier.testTag("row-needs"))
        RowMark.BACK ->
            Text(
                "Back",
                modifier.testTag("row-back"),
                color = colors[ColorTokens.statusWorking],
                fontWeight = FontWeight.Medium,
                style = MaterialTheme.typography.bodySmall,
            )
        RowMark.NEW -> Dot(colors[ColorTokens.statusWorking], modifier.testTag("row-new"))
        RowMark.WORKING -> {
            val working = modifier.testTag("row-working")
            if (still) return Dot(colors[ColorTokens.statusWorking], working)
            val pulse = rememberMovement(rowPulse)
            Dot(
                colors[ColorTokens.statusWorking],
                working.graphicsLayer { alpha = pulse.floatValue },
            )
        }
    }
}

private val rowPulse = pulse(1100, FastOutSlowInEasing)

@Composable
internal fun Dot(color: Color, modifier: Modifier) {
    Box(modifier.size(14.dp).padding(2.5.dp).background(color, CircleShape))
}

@Composable
private fun Sentence(
    row: SessionRow,
    places: List<String>,
    found: FoundPlace?,
    maxLines: Int,
    modifier: Modifier,
) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val tokens = LocalWhalesharkColors.current
    val color =
        when {
            row.session.state == SessionState.NEEDS_YOU -> tokens[ColorTokens.statusApprBadgeFg]
            row.session.state == SessionState.ERROR -> tokens[ColorTokens.statusError]
            else -> quiet
        }
    val highlight =
        SpanStyle(
            MaterialTheme.colorScheme.onSurface,
            background = MaterialTheme.colorScheme.primary.copy(alpha = 0.22f),
        )
    val text =
        remember(row, places, color, found, highlight) {
            buildAnnotatedString {
                append(places.joinToString(" · "))
                if (found != null) {
                    append(" · ")
                    for (piece in found.line) if (piece.found)
                        withStyle(highlight) { append(revealHidden(piece.text)) }
                    else append(revealHidden(piece.text))
                } else if (row.sentence != null) {
                    if (places.isNotEmpty()) append(" · ")
                    withStyle(SpanStyle(color)) { append(revealHidden(row.sentence)) }
                }
            }
        }
    if (text.isEmpty()) return
    Text(
        text,
        modifier,
        color = quiet,
        inlineContent = marks,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** The computer of a row while it cannot be reached, so that the row is the last known. */
@Composable
private fun AwayMark(name: String) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.padding(start = 12.dp).widthIn(max = 140.dp).testTag("row-away"),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        Icon(LineIcons.cloudOff, contentDescription = null, Modifier.size(16.dp), tint = quiet)
        Text(
            name.oneLine(),
            color = quiet,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

@Composable
internal fun RowFailure(actions: RowActions?) {
    val message = actions?.failure ?: return
    val brief = actions.failedAction == RowAction.SUGGEST
    Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            message,
            Modifier.weight(1f)
                .heightIn(max = 88.dp)
                .verticalScroll(rememberScrollState())
                .semantics { liveRegion = LiveRegionMode.Polite },
            maxLines = if (brief) 1 else Int.MAX_VALUE,
            overflow = if (brief) TextOverflow.Ellipsis else TextOverflow.Clip,
            color = MaterialTheme.colorScheme.error,
        )
        IconAction(LineIcons.x, "Dismiss", "dismiss-row-failure", onClick = actions::dismissFailure)
    }
}

/** How long the line about a session or a thread stands, in milliseconds. */
internal const val LINE_MS = 8000L

@Composable
internal fun UndoLine(machine: MachineSessions) {
    val actions = machine.rowActions
    val done = actions.done ?: return
    val shown = undoTime(LINE_MS)
    LaunchedEffect(done, shown) {
        delay(shown)
        actions.dismissDone()
    }
    FloatingLine(Modifier.testTag("undo-line")) {
        SlimLine(
            done.text,
            "Undo",
            "undo",
            done.action.icon,
            dismiss = actions::dismissDone,
            announced = true,
            enabled =
                done.cancelWaiting != null ||
                    done.connection != null && machine.connection === done.connection,
            above = 0.dp,
            onClick = actions::undo,
        )
    }
}
