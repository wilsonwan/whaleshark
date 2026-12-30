package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MissionAsk
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal const val ROOM_FOR_REQUEST = 0.7f

/** How the person left the list of threads of one [project] of a [machine]. */
@Stable
internal class ThreadsPlace(private val machine: MachineSessions, private val project: String) {
    val list = LazyListState()

    /** What [list] showed last, and for which words of the [search]. */
    var shown = emptyList<ShownThread>()
    var shownFor = ""

    val search = ThreadSearch()

    /** What was written for each ask of the coordinator and not sent, also in the chat. */
    val words = mutableStateMapOf<String, String>()

    fun open(section: ThreadSection, archived: Boolean) =
        machine.folds.opened(machine.machineId, project, section.group) ?: section.opens(archived)

    fun toggle(heading: ThreadItem.Heading) {
        machine.folds.keep(machine.machineId, project, heading.group, !heading.open)
    }
}

/**
 * Keeps the place in the list when its first row moves, also while the list is not drawn. The list
 * would follow the row by its key. It begins at its top for other words of the search.
 */
@Composable
internal fun KeepPlace(place: ThreadsPlace, shown: List<ShownThread>) {
    val words = place.search.words
    SideEffect(place, shown, words) {
        Snapshot.withoutReadObservation {
            val before = place.shown.byKey()
            place.shown = shown
            if (place.shownFor != words) {
                place.shownFor = words
                place.list.requestScrollToItem(0)
                return@withoutReadObservation
            }
            val now = shown.byKey()
            val state = place.list
            val first = state.firstVisibleItemIndex
            val seen = state.layoutInfo.visibleItemsInfo.filter { it.index >= first }
            val top = seen.firstOrNull() ?: return@withoutReadObservation
            val old = before[top.key] ?: return@withoutReadObservation
            fun kept(what: (ShownThread) -> Any) = seen.find { one ->
                val was = before[one.key]
                val item = now[one.key]
                was != null && item != null && what(was.value) == what(item.value)
            }
            val stays = kept { it.group to it.at } ?: kept { it.group }
            if (stays == null) {
                state.requestScrollToItem(first)
                return@withoutReadObservation
            }
            val moved = now.getValue(stays.key).index - before.getValue(stays.key).index
            if (now[top.key]?.index != old.index + moved)
                state.requestScrollToItem(stays.index + moved, -stays.offset)
        }
    }
}

private fun List<ShownThread>.byKey(): Map<Any, IndexedValue<ShownThread>> =
    withIndex().associateBy { it.value.item.key }

internal fun LazyListScope.threads(view: MissionView, shown: List<ShownThread>) {
    if (shown.isEmpty())
        return nothing("No threads yet. Work that the coordinator starts shows up here.")
    items(shown, { it.item.key }, { it.item::class }) { shown ->
        when (val item = shown.item) {
            is ThreadItem.Heading ->
                ThreadHeading(
                    item,
                    if (view.threads.search.words.isNotEmpty()) null
                    else ({ view.threads.toggle(item) }),
                )
            is ThreadItem.Thread -> {
                ThreadLine(view.facts(item.thread), view.rows)
                ThreadFiles(view.files, item.thread, signSize + signGap)
            }
            is ThreadItem.Request -> SessionAsks(view, item)
            is ThreadItem.Asked -> AskRow(view, item)
            is ThreadItem.Coordinator ->
                ItemRow(
                    "The coordinator asks for something",
                    "project-coordinator-asks",
                    ThreadState.WAITING,
                    waiting(item.at, view.now),
                    view.doors.chat?.let { { it(null) } },
                )
        }
    }
}

@Composable
private fun ThreadHeading(group: ThreadItem.Heading, toggle: (() -> Unit)?) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .padding(top = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .then(
                if (toggle == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = toggle)
            )
            .heightIn(min = touchTarget)
            .testTag(group.key)
            .semantics(mergeDescendants = true) {
                heading()
                if (toggle != null) stateDescription = if (group.open) "Expanded" else "Collapsed"
            }
            .padding(horizontal = 12.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            "${group.group.title} · ${group.count}",
            Modifier.weight(1f, fill = false),
            color = quiet,
            style = MaterialTheme.typography.bodyMedium,
        )
        if (toggle != null)
            Icon(
                if (group.open) LineIcons.chevronDown else LineIcons.chevronRight,
                contentDescription = null,
                Modifier.size(16.dp),
                tint = quiet,
            )
    }
}

private val signGap = 12.dp

/** Marks the row of the thread that is open beside the list, as the open project is in its list. */
private fun Modifier.openThread(color: Color) = drawBehind {
    val side = 8.dp.toPx()
    drawRoundRect(
        color,
        Offset(side, 0f),
        Size(size.width - 2 * side, size.height),
        CornerRadius(rowCorner.toPx()),
    )
}

@Composable
private fun ThreadLine(thread: ThreadFacts, acts: ThreadRowActs) =
    ThreadSwipe(thread, acts) { presses ->
        val line = thread.line
        val colors = LocalWhalesharkColors.current
        Row(
            Modifier.fillMaxWidth()
                .then(if (thread.isOpen) Modifier.openThread(fillColor()) else Modifier)
                .then(presses)
                .heightIn(min = touchTarget)
                .then(missionSide)
                .padding(vertical = 8.dp),
            Arrangement.spacedBy(signGap),
            if (line == null) Alignment.CenterVertically else Alignment.Top,
        ) {
            ThreadSign(thread.state, !thread.connected, Modifier.padding(vertical = 2.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OneLine(
                        thread.title,
                        MaterialTheme.typography.bodyLarge,
                        Modifier.weight(1f),
                        weight = if (thread.unread) FontWeight.Medium else FontWeight.Normal,
                    )
                    thread.linked?.let { PullMark(it, Modifier.padding(start = 12.dp)) }
                    val end = Modifier.padding(start = 12.dp)
                    if (thread.unread)
                        Dot(colors[ColorTokens.statusWorking], end.testTag("thread-new"))
                    else if (thread.age != null)
                        Text(
                            thread.age,
                            end,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall,
                        )
                }
                if (line != null)
                    OneLine(
                        line.words,
                        MaterialTheme.typography.bodyMedium,
                        color = colors[line.color],
                    )
            }
        }
    }

/** A text of an agent in a row, which large text may need more lines for. */
@Composable
private fun OneLine(
    text: String,
    style: TextStyle,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    weight: FontWeight? = null,
) =
    Text(
        remember(text) { revealHidden(text.oneLine()) },
        modifier,
        color = color,
        fontWeight = weight,
        inlineContent = marks,
        maxLines = rowLines(),
        overflow = TextOverflow.Ellipsis,
        style = style,
    )

/** One thing with its sign, or with the room for it where that is null. */
@Composable
private fun ItemRow(
    title: String,
    tag: String,
    sign: ThreadState?,
    detail: String,
    open: (() -> Unit)? = null,
    under: @Composable () -> Unit = {},
) =
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (open == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = open)
            )
            .testTag(tag)
            .heightIn(min = touchTarget)
            .then(missionSide)
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(signGap),
    ) {
        Box(Modifier.padding(vertical = 2.dp).size(signSize)) {
            if (sign != null) ThreadSign(sign, still = true)
        }
        Column(Modifier.weight(1f)) {
            Revealed(title)
            if (detail.isNotEmpty()) QuietWords(detail)
            under()
        }
    }

/**
 * The request of a session of the project. It is answered here unless the conversation beside it
 * shows it.
 */
@Composable
private fun SessionAsks(view: MissionView, item: ThreadItem.Request) {
    val asking = item.asking
    val sessions = view.sessions
    val connection = view.source.connected?.takeIf { view.row.archivedAt == null }
    val epoch = view.source.directory.cursor?.epoch
    val summary = asking.session.request
    val row = view.source.directory.session(asking.id)?.let(view.source.directory::sessionRow)
    val title = row?.title ?: asking.session.title
    if (item.thread == null)
        ItemRow(
            title,
            "asking-${asking.id}",
            ThreadState.WAITING,
            waiting(asking.at, view.now),
            view.opens(asking.id),
        )
    else if (asking.id != item.thread.own)
        AskedBy(
            title,
            asking.id,
            view.opens(asking.id),
            missionSide.padding(start = signSize + signGap),
        )
    if (view.doors.pane != null || epoch == null || summary == null || row == null) return
    val controls = remember(sessions, asking.id, epoch) { sessions.composerFor(asking.id, epoch) }
    DisposableEffect(controls) { onDispose(controls.showBeside()) }
    val request = requestBeside(controls, summary, connection)
    if (request == null || connection == null || request.closed) return
    val agent = row.agentName(sessions.agents)
    val ask = Ask(request, connection, agent, inProject = true)
    val room = LocalWindowInfo.current.containerDpSize.height * ROOM_FOR_REQUEST
    key(request) {
        if (summary.kind == "secret")
            SecretSheet(request, view.source.state, agent, row.project, view.source.name)
        Column {
            if (request.collapsed) RequestLine(ask) { request.collapsed = false }
            else
                RequestPanel(ask, room, scrolls = { view.threads.list.isScrollInProgress }) {
                    request.collapsed = true
                }
        }
    }
}

/** The request that waits in a session which need not be the open one, as it is read. */
@Composable
internal fun requestBeside(
    controls: ComposerState,
    summary: SessionRequest,
    connection: Connected?,
): PendingRequest? {
    val request = controls.request?.takeIf { it.summary == summary }
    LaunchedEffect(controls, summary, request, connection) {
        val shown = request ?: PendingRequest(controls, summary).also { controls.request = it }
        shown.connect(connection)
    }
    return request
}

/** Whose request stands below, when it is not of the thread's own session. */
@Composable
internal fun AskedBy(
    title: String,
    session: String,
    open: (() -> Unit)?,
    modifier: Modifier = Modifier,
) =
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (open == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = open)
            )
            .testTag("asked-by-$session")
            .heightIn(min = touchTarget)
            .then(modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OneLine(
            "Asked by $title",
            MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }

/** A question of the coordinator, or a result to look at. */
@Composable
private fun AskRow(view: MissionView, item: ThreadItem.Asked) {
    val ask = item.ask
    val look = view.opens(ask.session ?: item.thread?.own.takeIf { ask.look })
    val pause = view.sessions.missions.pauses.of(view.id)
    val canAnswer = view.able && view.row.archivedAt == null && !pause.holds
    val refused = view.desk.refused[ask.id]
    fun answer(text: String?) = view.desk.answer(ask.id, text)
    ItemRow(
        ask.text,
        "ask-${ask.id}",
        if (item.below) null else if (ask.look) ThreadState.REVIEW else ThreadState.WAITING,
        listOfNotNull(
                item.thread?.title?.takeUnless { item.below },
                waiting(ask.at, view.now),
            )
            .joinToString(" · "),
    ) {
        FlowRow(
            Modifier.padding(top = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (look != null)
                Action(
                    "Look",
                    "ask-look-${ask.id}",
                    look = if (ask.look) Look.FILLED else Look.TONAL,
                    onClick = look,
                )
            for ((index, choice) in ask.choices.withIndex()) Action(
                "ask-choice-${ask.id}-$index",
                canAnswer,
                if (index == 0 && !ask.look) Look.FILLED else Look.TONAL,
                Modifier.markUnsent(refused == choice),
                { answer(choice) },
            ) {
                AskChoice(choice)
            }
            if (ask.look && ask.choices.isEmpty())
                Action(
                    "Looks good",
                    "ask-good-${ask.id}",
                    Modifier.markUnsent(refused == ask.approval.orEmpty()),
                    enabled = canAnswer,
                    look = Look.TONAL,
                ) {
                    answer(ask.approval)
                }
        }
        AskWords(
            ask,
            view.threads.words,
            canAnswer,
            pause.holds,
            Modifier.padding(top = 4.dp),
            ::answer,
        )
        if (refused != null)
            MessageLine(
                if (refused in ask.choices) "Not sent · ${revealHidden(refused).text}"
                else "Not sent"
            )
        PausedNote(pause)
    }
}

@Composable
private fun AskChoice(choice: String) {
    val words = remember(choice) { choiceWords(choice) }
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(words.label, textAlign = TextAlign.Center)
        if (words.advised) Text("Recommended", style = MaterialTheme.typography.labelSmall)
    }
}

/** What approving the result sends, or null when that only closes the ask. */
internal val MissionAsk.approval
    get() = if (blocks) "Looks good" else null

/** The field for an answer in own words. What is written stays in [kept] until it is sent. */
@Composable
internal fun AskWords(
    ask: MissionAsk,
    kept: SnapshotStateMap<String, String>,
    canAnswer: Boolean,
    paused: Boolean,
    modifier: Modifier = Modifier,
    answer: (String) -> Unit,
) {
    var saved by rememberSaveable(ask.id) { mutableStateOf(kept[ask.id].orEmpty()) }
    LaunchedEffect(ask.id) { if (saved.isNotEmpty()) kept.putIfAbsent(ask.id, saved) }
    val words = kept[ask.id].orEmpty()
    val hint = if (ask.look) "What should be different?" else "Your answer"
    val written = words.trim()
    val fits = written.codePointCount(0, written.length) <= MissionLimits.ANSWER
    OutlinedTextField(
        words,
        {
            saved = it
            kept[ask.id] = it
        },
        modifier.fillMaxWidth().testTag("ask-words-${ask.id}").semantics {
            contentDescription = "$hint ${ask.text}"
        },
        enabled = !paused,
        placeholder = { Text(hint) },
        trailingIcon =
            if (written.isEmpty()) null
            else
                ({
                    IconAction(
                        LineIcons.arrowUp,
                        "Send",
                        "ask-send-${ask.id}",
                        enabled = canAnswer && fits,
                    ) {
                        answer(written)
                    }
                }),
        supportingText = if (fits) null else ({ Text("The answer is too long.") }),
        isError = !fits,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        maxLines = 6,
    )
}
