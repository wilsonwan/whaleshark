package io.github.wilsonwan.whaleshark

import android.os.Bundle
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.SubagentPlace
import io.github.wilsonwan.whaleshark.protocol.SubagentStatus
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay

/**
 * What the conversation needs to show subagents and the senders of messages: the ids of the
 * [agents], the title of a session by its id, what a press on the line of subagents does, and what
 * opens a session.
 */
@Immutable
internal class SubagentLinks(
    val agents: Set<String> = emptySet(),
    val sessionTitle: (String) -> String? = { null },
    val openSession: ((String) -> Unit)? = null,
    val open: (List<TimelineItem>) -> Unit = {},
)

/** The subagents that the agent started one after the other, as one line. */
@Composable
internal fun SubagentsLine(items: List<TimelineItem>, links: SubagentLinks) {
    val all = remember(items) { items.mapNotNull { it.content as? ItemContent.Subagent } }
    val running = all.count { it.status == SubagentStatus.RUNNING }
    val failed = all.count { it.status == SubagentStatus.FAILED }
    val only = all.singleOrNull()
    only?.on?.let {
        return AwaySubagentLine(only, it, links)
    }
    val title =
        remember(only, all.size, links) { only?.title(links.agents) ?: "${all.size} subagents" }
    val end =
        when {
            only != null -> only.state.words.takeUnless { only.status == SubagentStatus.DONE }
            running > 0 -> "$running running"
            failed > 0 -> "$failed failed"
            else -> null
        }
    val name = if (only == null) title else "Subagent: $title"
    QuietLine(
        title,
        "subagents",
        listOfNotNull(name, end).joinToString(", "),
        LineIcons.bot,
        end = {
            if (end != null)
                Text(
                    end,
                    color =
                        if (running == 0 && failed > 0) MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    style = quietText,
                )
        },
    ) {
        links.open(items)
    }
}

/** One on another computer. It opens the session there, where all that it did can be read. */
@Composable
private fun AwaySubagentLine(
    subagent: ItemContent.Subagent,
    on: SubagentPlace,
    links: SubagentLinks,
) {
    val known = knownComputer(on)
    val doors = LocalProjectDoors.current
    val title = remember(subagent, links) { subagent.title(links.agents) }
    val place = subagent.placeWords(known).orEmpty()
    val end = subagent.state.words.takeUnless { subagent.status == SubagentStatus.DONE }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    QuietLine(
        title,
        "subagents",
        listOfNotNull("Subagent: $title", place, end).joinToString(", "),
        LineIcons.bot,
        end = {
            Text("·", color = muted, style = quietText)
            Text(
                remember(place) { revealHidden(place) },
                Modifier.weight(1f, fill = false).testTag("subagent-computer"),
                color = muted,
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = quietText,
            )
            if (end != null)
                Text(
                    end,
                    color =
                        if (subagent.status == SubagentStatus.FAILED)
                            MaterialTheme.colorScheme.error
                        else muted,
                    maxLines = 1,
                    style = quietText,
                )
        },
        open =
            if (known?.hasSession != true || doors == null) null
            else ({ doors.session(known.connection, on.session) }),
    )
}

/** Which subagents the sheet shows. A null [among] means all, and a [direct] one has no list. */
@Stable
internal class SubagentsView(
    val among: Set<String>? = null,
    chosen: String? = null,
    val direct: Boolean = false,
) {
    var chosen by mutableStateOf(chosen)

    companion object {
        val saver =
            Saver<SubagentsView?, Bundle>(
                { view ->
                    view?.let {
                        Bundle().apply {
                            putStringArray("among", it.among?.toTypedArray())
                            putString("chosen", it.chosen)
                            putBoolean("direct", it.direct)
                        }
                    }
                },
                {
                    SubagentsView(
                        it.getStringArray("among")?.toSet(),
                        it.getString("chosen"),
                        it.getBoolean("direct"),
                    )
                },
            )
    }
}

internal class SubagentsShown(
    val children: List<SessionRow>,
    val runs: List<Subagent.Task>,
    val book: SubagentBook,
    val agents: AgentList,
    val timeline: TimelineSnapshot,
    val connection: Connected?,
    val stopsTasks: Boolean,
    val computers: Map<SubagentPlace, KnownComputer> = emptyMap(),
) {
    val list = subagentList(book.session, children, runs)
    val background = list.filterNot {
        it is Subagent.Task &&
            it.content.matchingChildren(book.session, children, forBackground = true).any()
    }

    /** Whether there is one, or may be one further back. */
    val found
        get() = timeline.detached || list.isNotEmpty() || book.hasOlder(timeline)

    fun childOf(run: Subagent.Task) =
        run.content.matchingChildren(book.session, children).singleOrNull()

    fun computerOf(subagent: Subagent) =
        (subagent as? Subagent.Task)?.content?.on?.let(computers::get)

    fun canStop(subagent: Subagent) =
        if (subagent is Subagent.Task && subagent.content.on != null)
            subagent.state == SubagentState.RUNNING && computerOf(subagent)?.canStop == true
        else canStopHere(subagent)

    private fun canStopHere(subagent: Subagent) =
        connection != null &&
            when (subagent) {
                is Subagent.Child ->
                    subagent.row.session.archivedAt == null &&
                        (subagent.state == SubagentState.RUNNING ||
                            subagent.state == SubagentState.ASKS)
                is Subagent.Task ->
                    subagent.state == SubagentState.RUNNING &&
                        (stopsTasks || childOf(subagent) != null)
            }

    fun stop(subagent: Subagent, stops: Stops = book.stops) {
        val key = subagent.key
        when (subagent) {
            is Subagent.Child -> stops.stop(key) { stop(key) }
            is Subagent.Task -> {
                val on = subagent.content.on
                if (on == null) stops.stop(key) { stopSubagent(book.session, key) }
                else
                    computerOf(subagent)?.sessions?.let { stops.stop(key, it) { stop(on.session) } }
            }
        }
    }

    /** The agent of one on another computer, and that computer. */
    fun placeWords(task: Subagent.Task): List<String> {
        val place = task.content.placeWords(computerOf(task)) ?: return emptyList()
        val agent = task.content.description
        return listOfNotNull(agents.name(agent).oneLine().ifEmpty { null }, place)
    }

    fun title(subagent: Subagent) =
        when (subagent) {
            is Subagent.Child -> subagent.row.title
            is Subagent.Task -> subagent.content.title(agents.cached.mapTo(HashSet()) { it.id })
        }
}

@Composable
internal fun rememberRuns(
    timeline: TimelineSnapshot,
    book: SubagentBook,
): List<Subagent.Task> =
    remember(timeline.items, timeline.liveRuns, book.older) {
        (book.older + timeline.subagents)
            .groupBy { it.id }
            .values
            .mapNotNull { same ->
                val item = same.maxBy { it.rev }
                (item.content as? ItemContent.Subagent)?.let { Subagent.Task(item, it) }
            }
    }

@Composable
internal fun SubagentsSheet(
    view: SubagentsView,
    shown: SubagentsShown,
    openSession: (String) -> Unit,
    openAway: (KnownComputer, session: String) -> Unit,
    close: () -> Unit,
) {
    var stopping by remember { mutableStateOf<Subagent?>(null) }
    val task = view.chosen?.let { key -> shown.runs.find { it.key == key } }
    Sheet("Subagents", close, heading = false) {
        val back = {
            if (view.direct) close() else view.chosen = null
        }
        BackHandler(task != null && !view.direct) { back() }
        if (task != null) {
            if (view.direct) SheetHeader("Subagent", LineIcons.x, "Close", "close-subagent", close)
            else SheetHeader("Subagent", LineIcons.arrowLeft, "Back", "subagent-back", back)
            SubagentDetail(task, shown, openSession, openAway) { stopping = task }
        } else {
            SheetHeader("Subagents", LineIcons.x, "Close", "close-subagents", close)
            SubagentRows(view, shown, openSession) { stopping = it }
        }
    }
    stopping?.let { subagent ->
        StopSubagent(shown.title(subagent), { stopping = null }) { shown.stop(subagent) }
    }
}

@Composable
private fun ColumnScope.SubagentRows(
    view: SubagentsView,
    shown: SubagentsShown,
    openSession: (String) -> Unit,
    stop: (Subagent) -> Unit,
) {
    val rows =
        remember(shown, view) {
            view.among?.let { keys -> shown.runs.filter { it.key in keys } } ?: shown.list
        }
    LaunchedEffect(shown.book, shown.connection, view.among) {
        if (view.among == null) shown.connection?.let { shown.book.lookFromLatest(it, shown) }
    }
    val older = view.among == null && shown.book.hasOlder(shown.timeline)
    LazyColumn(
        Modifier.weight(1f, fill = false).testTag("subagent-list"),
        rememberLazyListState(),
        PaddingValues(start = sheetMargin, top = 12.dp, end = sheetMargin, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        if (rows.isEmpty())
            item {
                Quiet(
                    LineIcons.bot,
                    if (older) "No subagents in the newest part of this conversation"
                    else "This session has no subagents",
                )
            }
        items(rows, { it.key }) { subagent ->
            SubagentRow(subagent, shown, { stop(subagent) }) {
                if (subagent is Subagent.Child) openSession(subagent.key)
                else view.chosen = subagent.key
            }
        }
        if (older || view.among == null && shown.book.problem != null)
            item {
                Column(
                    Modifier.fillMaxWidth().padding(top = 12.dp),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterHorizontally,
                ) {
                    val book = shown.book
                    val connection = shown.connection
                    book.problem?.let { MessageLine(it) }
                    Action(
                        when {
                            book.looking -> "Looking…"
                            book.problem != null -> "Try again"
                            else -> "Look further back"
                        },
                        "look-back",
                        enabled = connection != null && !book.looking,
                    ) {
                        if (connection != null) book.lookBack(connection, shown)
                    }
                }
            }
    }
}

@Composable
private fun SubagentRow(
    subagent: Subagent,
    shown: SubagentsShown,
    stop: () -> Unit,
    open: () -> Unit,
) {
    val title = shown.title(subagent)
    val words =
        when (subagent) {
            is Subagent.Child -> {
                val row = subagent.row
                listOfNotNull(
                    row.agentName(shown.agents),
                    subagent.state.words,
                    "Archived".takeIf { row.session.archivedAt != null },
                    row.sentence.takeIf { subagent.state <= SubagentState.RUNNING },
                )
            }
            is Subagent.Task ->
                listOfNotNull(
                    subagent.content.name?.oneLine()?.takeIf { it != title },
                    *shown.placeWords(subagent).toTypedArray(),
                    subagent.timed(),
                    subagent.content.progress?.toolUses?.let(::tools),
                    subagent.content.progress?.lastTool?.oneLine()?.takeIf {
                        it.isNotEmpty() && subagent.state == SubagentState.RUNNING
                    },
                )
        }
    val problem = shown.book.problem(subagent)
    Column {
        SheetGroup {
            SheetRow(
                title,
                "subagent-${subagent.key}",
                opens(open = open),
                detail = words.joinToString(" · "),
                detailLines = 3,
                icon = { StateIcon(subagent.state) },
                trailing = {
                    if (shown.book.stopping(subagent))
                        Text(
                            "Stopping…",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    else if (shown.canStop(subagent))
                        Chip("Stop", "stop-${subagent.key}", label = "Stop $title", onClick = stop)
                },
            )
        }
        if (problem != null)
            Box(Modifier.padding(horizontal = rowPadding, vertical = 8.dp)) { MessageLine(problem) }
    }
}

@Composable
internal fun StateIcon(state: SubagentState) {
    val colors = LocalWhalesharkColors.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val (icon, tint) =
        when (state) {
            SubagentState.ASKS -> LineIcons.circleHelp to colors[ColorTokens.statusApprBadgeFg]
            SubagentState.RUNNING -> LineIcons.circlePlay to colors[ColorTokens.statusWorking]
            SubagentState.DONE -> LineIcons.check to muted
            SubagentState.FAILED -> LineIcons.circleAlert to colors[ColorTokens.statusError]
            SubagentState.STOPPED -> LineIcons.square to muted
        }
    Icon(icon, contentDescription = null, Modifier.size(20.dp), tint = tint)
}

private fun tools(count: Long) =
    when (count) {
        0L -> null
        1L -> "1 tool"
        else -> "${count.grouped()} tools"
    }

/** The state with how long it took, or has taken so far. */
@Composable
private fun Subagent.Task.timed(): String {
    val running = state == SubagentState.RUNNING
    val now = LocalServerNow.current
    val passed by
        produceState(now() - item.time, item.time, running, now) {
            while (running) {
                value = now() - item.time
                delay(1000)
            }
        }
    val time = if (running) passed else content.duration
    return listOfNotNull(state.words, time?.let(::elapsed)).joinToString(" ")
}

@Composable
private fun ColumnScope.SubagentDetail(
    task: Subagent.Task,
    shown: SubagentsShown,
    openSession: (String) -> Unit,
    openAway: (KnownComputer, session: String) -> Unit,
    stop: () -> Unit,
) {
    val content = task.content
    val title = shown.title(task)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val cache = remember { MarkdownCache() }
    val progress = content.progress
    val figures =
        listOfNotNull(
                content.name?.oneLine()?.takeIf { it != title },
                *shown.placeWords(task).toTypedArray(),
                progress?.toolUses?.let(::tools),
                progress?.tokens?.takeIf { it > 0 }?.let { "${it.grouped()} tokens" },
                content.depth?.takeIf { it > 1 }?.let { "Depth $it" },
            )
            .joinToString(" · ")
    Column(
        Modifier.weight(1f, fill = false)
            .testTag("subagent-detail")
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        ProvideTextStyle(MaterialTheme.typography.titleMedium) {
            Revealed(if (title == content.description.oneLine()) content.description else title)
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StateIcon(task.state)
            Text(
                task.timed(),
                Modifier.weight(1f),
                color =
                    if (task.state == SubagentState.FAILED) MaterialTheme.colorScheme.error
                    else LocalContentColor.current,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        if (content.error?.isNotEmpty() == true)
            CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.error) {
                Revealed(content.error.orEmpty())
            }
        CompositionLocalProvider(LocalContentColor provides muted) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                if (figures.isNotEmpty()) Revealed(figures)
                if (task.state == SubagentState.RUNNING) {
                    progress?.lastTool?.takeIf { it.isNotEmpty() }?.let { Revealed(it, 3) }
                    progress?.summary?.takeIf { it.isNotEmpty() }?.let { Revealed(it) }
                }
            }
        }
        shown.book.problem(task)?.let { MessageLine(it) }
        if (shown.book.stopping(task) || shown.canStop(task))
            Action(
                if (shown.book.stopping(task)) "Stopping…" else "Stop",
                "stop-subagent",
                enabled = !shown.book.stopping(task),
                look = Look.DANGER,
                icon = LineIcons.square,
                onClick = stop,
            )
        shown.childOf(task)?.let { child ->
            Action("Open its session", "open-subagent", icon = LineIcons.messagesSquare) {
                openSession(child.id)
            }
        }
        val on = content.on
        val computer = shown.computerOf(task)
        if (on != null && computer?.hasSession == true)
            Action("Open its session", "open-subagent", icon = LineIcons.messagesSquare) {
                openAway(computer, on.session)
            }
        content.result
            ?.takeIf { it.isNotEmpty() }
            ?.let { result ->
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                val source =
                    remember(result) {
                        MarkdownSource(
                            task.key,
                            listOf(task.key to task.item.rev),
                            result,
                            false,
                        )
                    }
                MessageText {
                    Copyable(result) { Markdown(source, cache) {} }
                }
                if (content.resultCut)
                    Text(
                        "Report cut short",
                        color = muted,
                        style = MaterialTheme.typography.bodyMedium,
                    )
            }
    }
}

@Composable
private fun StopSubagent(name: String, close: () -> Unit, stop: () -> Unit) =
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("stop-dialog"),
        title = { Text("Stop this subagent?") },
        text = { Revealed("$name stops where it is. What it has already changed stays.") },
        confirmButton = {
            Action("Stop", "confirm-stop", look = Look.DANGER) {
                close()
                stop()
            }
        },
        dismissButton = { Action("Cancel", "cancel-stop", onClick = close) },
    )
