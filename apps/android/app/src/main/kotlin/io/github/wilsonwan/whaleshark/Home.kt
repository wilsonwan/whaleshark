package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The id of a project is its own only within its connection. */
internal data class ProjectFilter(val connection: String, val project: String)

internal data class HomeFilter(
    val connection: String? = null,
    val project: ProjectFilter? = null,
) {
    val active
        get() = connection != null || project != null

    fun shows(source: HomeSource) =
        (connection == null || connection == source.id) &&
            (project == null || project.connection == source.id)
}

/** Kept above the list, which moves to another place in the window when the phone unfolds. */
internal class HomeView(
    val listState: LazyListState,
    filtering: MutableState<Boolean>,
    snoozed: MutableState<Boolean>,
    search: MutableState<String?>,
) {
    var filtering by filtering
    var snoozed by snoozed

    /** Null while there is no search. */
    var search by search
}

@Composable
internal fun rememberHomeView(): HomeView {
    val listState = rememberLazyListState()
    val filtering = rememberSaveable { mutableStateOf(false) }
    val snoozed = rememberSaveable { mutableStateOf(false) }
    val search = rememberSaveable { mutableStateOf<String?>(null) }
    return remember(listState) { HomeView(listState, filtering, snoozed, search) }
}

internal class HomeActions(
    val open: (connection: String, session: String) -> Unit,
    val filter: (HomeFilter) -> Unit,
    val archives: (String) -> Unit,
    val addProject: (String) -> Unit,
    val start: Starter?,
)

/** The message box that starts a session: what its closed form shows, and its [open] form. */
internal class Starter(
    val draft: Draft,
    val failure: String?,
    val opened: Boolean,
    val toggle: (Boolean) -> Unit,
    val open: @Composable (room: Dp) -> Unit,
)

/** While it connects, a connection keeps the trouble it had, so that its line does not blink. */
@Composable
internal fun Machine.source(): HomeSource {
    val state = state()
    var last by remember(sessions) { mutableStateOf<Trouble?>(null) }
    val trouble = if (state is MachineState.Connecting) last else trouble(name, state)
    SideEffect { last = trouble }
    return HomeSource(entry.id, name, icon, state, directory(), sessions, trouble)
}

@Composable
private fun sessionClock(sources: List<HomeSource>, currentTime: () -> Long): Long {
    val phase by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val directories = sources.map { it.directory }
    val now by
        produceState(currentTime(), directories, phase) {
            while (true) {
                val time = currentTime()
                value = time
                if (phase != Lifecycle.State.RESUMED) break
                val next =
                    directories
                        .asSequence()
                        .flatMap { it.entities.values }
                        .mapNotNull { (it.data as? EntityData.Session)?.snoozedUntil }
                        .filter { it > time }
                        .minOrNull()
                delay(if (next == null) 60000L else minOf(60000L, next - time))
            }
        }
    return now
}

private const val LOW_WINDOW = 360

@Composable
internal fun HomePane(
    frame: Frame,
    sources: List<HomeSource>,
    filter: HomeFilter,
    view: HomeView,
    selected: String?,
    actions: HomeActions,
    opening: Boolean = false,
    notice: @Composable () -> Unit = {},
    currentTime: () -> Long = System::currentTimeMillis,
) {
    val now = sessionClock(sources, currentTime)
    val low = LocalWindowInfo.current.containerDpSize.height < LOW_WINDOW.dp
    val start = actions.start.takeIf { view.search == null }
    val composing = start?.opened == true
    val several = sources.size > 1
    val shown = sources.filter(filter::shows)
    val rows = shown.flatMap { source ->
        key(source.id) {
            remember(source.directory, filter.project) {
                source.directory
                    .sessions()
                    .filter {
                        filter.project == null || it.session.project == filter.project.project
                    }
                    .map { HomeRow(source.id, it) }
            }
        }
    }
    val search = view.search
    val list = remember(rows, now, search) { homeList(rows, now, search.orEmpty()) }
    val byId = sources.associateBy { it.id }
    StayAtTop(view.listState, (list.waiting + list.recent).firstOrNull()?.key)
    TabPage(
        frame,
        listOfNotNull(
            if (search == null)
                HeaderAction(LineIcons.search, "Search", "search") {
                    start?.toggle(false)
                    view.search = ""
                }
            else null,
            HeaderAction(LineIcons.funnel, "Filter", "filter", active = filter.active) {
                view.filtering = true
            },
        ),
        search =
            search?.let {
                HeaderSearch(
                    it,
                    "Search sessions",
                    "session-search",
                    { text ->
                        view.search = text
                        view.listState.requestScrollToItem(0)
                    },
                ) {
                    view.search = null
                }
            },
    ) {
        BoxWithConstraints(Modifier.weight(1f)) {
            val room = maxHeight
            Column(if (composing) Modifier.clearAndSetSemantics {} else Modifier) {
                for (source in sources) key(source.id) { RowFailure(source.sessions?.rowActions) }
                FilterChips(sources, filter, actions.filter)
                notice()
                if (opening) SlimText("Opening the session…")
                Box(Modifier.weight(1f).testTag("home")) {
                    if (list.all.isEmpty())
                        HomeEmpty(shown, filter, search.orEmpty().trim(), actions)
                    else
                        LazyColumn(
                            Modifier.fillMaxSize().testTag("sessions"),
                            state = view.listState,
                            contentPadding = PaddingValues(bottom = 12.dp),
                        ) {
                            val item: @Composable (HomeRow) -> Unit = { row ->
                                val source = byId.getValue(row.connection)
                                SessionItem(row.row, source, now, selected == row.key, several) {
                                    actions.open(source.id, it)
                                }
                            }
                            fun group(title: String, rows: List<HomeRow>, count: Int? = null) {
                                if (rows.isEmpty()) return
                                item(contentType = "section") {
                                    SectionHeading(title, count = count)
                                }
                                items(rows, { it.key }, { "session" }) { item(it) }
                            }
                            group("Needs you", list.waiting, list.waiting.size)
                            group("Recent", list.recent)
                            if (list.snoozed.isNotEmpty() && !search.isNullOrBlank())
                                group("Snoozed", list.snoozed)
                            else if (list.snoozed.isNotEmpty()) {
                                item(contentType = "section") {
                                    SnoozedHeading(list.snoozed.size, view.snoozed) {
                                        view.snoozed = !view.snoozed
                                    }
                                }
                                if (view.snoozed)
                                    items(list.snoozed, { it.key }, { "session" }) { item(it) }
                            }
                            if (start != null && low)
                                item(contentType = "start") { StartBox(start) }
                        }
                    SessionAnnouncements(list, view.listState, selected)
                }
                if (start != null && !low) StartBox(start)
            }
            if (start != null) {
                Shade(composing) { start.toggle(false) }
                if (composing) Box(Modifier.align(Alignment.BottomCenter)) { start.open(room) }
            }
        }
    }
    if (view.filtering)
        FilterSheet(
            sources,
            filter,
            {
                actions.filter(it)
                view.listState.requestScrollToItem(0)
            },
            actions.archives,
        ) {
            view.filtering = false
        }
}

/** The list holds on to its first visible row, which would hide one that comes above it. */
@Composable
private fun StayAtTop(state: LazyListState, first: String?) {
    SideEffect(state, first) {
        Snapshot.withoutReadObservation {
            if (state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset == 0)
                state.requestScrollToItem(0)
        }
    }
}

@Composable
private fun SlimText(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** Fades what stands behind the open message box, which closes when the person taps there. */
@Composable
private fun Shade(shown: Boolean, close: () -> Unit) {
    val alpha by animateFloatAsState(if (shown) SHADE else 0f)
    val color = MaterialTheme.colorScheme.surfaceBright
    Box(
        Modifier.fillMaxSize()
            .drawBehind { drawRect(color, alpha = alpha) }
            .then(
                if (shown)
                    Modifier.testTag("shade").pointerInput(Unit) {
                        detectTapGestures { close() }
                    }
                else Modifier
            )
    )
}

private const val SHADE = 0.65f

/** The closed message box, with the text that waits in it. */
@Composable
private fun StartBox(start: Starter) {
    val colors = MaterialTheme.colorScheme
    val text = start.draft.text.trim().ifEmpty { start.draft.chips.firstOrNull()?.name.orEmpty() }
    if (start.failure != null)
        Box(Modifier.padding(horizontal = 24.dp)) { MessageLine(start.failure) }
    Surface(
        { start.toggle(true) },
        Modifier.fillMaxWidth()
            .padding(start = 12.dp, top = 8.dp, end = 12.dp, bottom = 4.dp)
            .testTag("new-session")
            .clearAndSetSemantics {
                contentDescription = START
                if (text.isNotEmpty()) stateDescription = text
                role = Role.Button
            },
        shape = RoundedCornerShape(28.dp),
        color = colors.surfaceContainer,
        contentColor = colors.onSurface,
        border = BorderStroke(1.dp, colors.outlineVariant),
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(horizontal = 10.dp, vertical = 4.dp),
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.plus,
                contentDescription = null,
                Modifier.padding(horizontal = 6.dp).size(iconSize),
            )
            Text(
                text.ifEmpty { START },
                Modifier.weight(1f),
                color = if (text.isEmpty()) colors.onSurfaceVariant else colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            Icon(LineIcons.mic, contentDescription = null, Modifier.size(iconSize))
            Disc(enabled = false) {
                Icon(LineIcons.arrowUp, contentDescription = null, Modifier.size(20.dp))
            }
        }
    }
}

@Composable
private fun FilterChips(
    sources: List<HomeSource>,
    filter: HomeFilter,
    change: (HomeFilter) -> Unit,
) {
    if (!filter.active) return
    Row(
        Modifier.fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(start = 16.dp, top = 8.dp, end = 16.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        val source = sources.find { it.id == filter.connection }
        if (source != null)
            Chip(
                source.name,
                "chip-connection",
                icon = { ConnectionIcon(source.icon) },
                removes = true,
            ) {
                change(filter.copy(connection = null, project = null))
            }
        val project = filter.project?.name(sources)
        if (project != null)
            Chip(
                project,
                "chip-project",
                icon = {
                    Icon(LineIcons.folder, contentDescription = null, Modifier.size(14.dp))
                },
                removes = true,
            ) {
                change(filter.copy(project = null))
            }
    }
}

private fun ProjectFilter.name(sources: List<HomeSource>) =
    sources.find { it.id == connection }?.directory?.projectList(project)?.chosen?.name

@Composable
private fun SnoozedHeading(count: Int, open: Boolean, toggle: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(role = Role.Button, onClick = toggle)
            .testTag("snoozed")
            .semantics {
                heading()
                stateDescription = if (open) "Expanded" else "Collapsed"
            }
            .padding(horizontal = 20.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(
            LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant
        ) {
            Icon(LineIcons.moon, contentDescription = null, Modifier.size(18.dp))
            Text(
                "Snoozed ($count)",
                Modifier.weight(1f),
                style = MaterialTheme.typography.titleSmall,
            )
            Icon(
                if (open) LineIcons.chevronDown else LineIcons.chevronRight,
                contentDescription = null,
                Modifier.size(18.dp),
            )
        }
    }
}

@Composable
private fun HomeEmpty(
    sources: List<HomeSource>,
    filter: HomeFilter,
    search: String,
    actions: HomeActions,
) {
    val known = sources.filter { it.directory.cursor != null }
    val project = filter.project?.name(sources)
    val withoutProjects =
        known.size == sources.size && known.all { it.directory.projects().isEmpty() }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        when {
            search.isNotEmpty() ->
                Quiet(
                    LineIcons.search,
                    "No session title has “$search” in it" +
                        if (filter.active) " with this filter." else ".",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            project != null -> Quiet(LineIcons.messagesSquare, "No sessions in $project.")
            known.isEmpty() ->
                if (sources.all { it.trouble == null }) Quiet(LineIcons.refreshCw, "Connecting…")
                else
                    Quiet(
                        LineIcons.messagesSquare,
                        "Sessions appear here when a connection works.",
                    )
            withoutProjects -> {
                val source = known.first()
                Quiet(
                    LineIcons.folder,
                    "Add a project on ${source.name} to start a session.",
                )
                Action("Add a project", "first-project", look = Look.FILLED) {
                    actions.addProject(source.id)
                }
            }
            else -> Quiet(LineIcons.messagesSquare, "No sessions yet. Start one below.")
        }
    }
}

@Composable
internal fun StartScreen(add: () -> Unit, scan: () -> Unit) {
    Column(
        Modifier.fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(32.dp)
            .testTag("start-screen"),
        Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(
            LineIcons.messagesSquare,
            contentDescription = null,
            Modifier.size(48.dp),
            tint = MaterialTheme.colorScheme.primary,
        )
        Text("Welcome to Whaleshark", style = MaterialTheme.typography.headlineSmall)
        Text(
            "Connect this phone to the computer your agents run on, to follow and steer their sessions from here.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Action(
            "Add a connection",
            "add",
            look = Look.FILLED,
            icon = LineIcons.plus,
            modifier = Modifier.widthIn(min = 240.dp),
            onClick = add,
        )
        Action(
            "Scan a code",
            "start-scan",
            icon = LineIcons.scanLine,
            modifier = Modifier.widthIn(min = 240.dp),
            onClick = scan,
        )
    }
}

@Composable
private fun BoxScope.SessionAnnouncements(
    list: HomeList,
    state: LazyListState,
    selected: String?,
) {
    val conversation by rememberUpdatedState(selected)
    val host = remember { SnackbarHostState() }
    val current by rememberUpdatedState(list)
    LaunchedEffect(state) {
        fun HomeList.waits(key: String) =
            all.find { it.key == key }
                ?.row
                ?.session
                ?.section(0)
                ?.let {
                    it == Section.NEEDS_YOU
                }
        var previous = current
        var visible = emptySet<Any>()
        snapshotFlow { current to state.layoutInfo.visibleItemsInfo.map { it.key } }
            .collect { (next, keys) ->
                if (previous !== next)
                    for (item in next.waiting) {
                        if (
                            item.key != conversation &&
                                item.key in visible &&
                                next.waits(item.key) == true &&
                                previous.waits(item.key) == false
                        )
                            launch { host.showSnackbar(item.row.announcement) }
                    }
                previous = next
                visible = keys.toSet()
            }
    }
    SnackbarHost(host, Modifier.align(Alignment.BottomCenter))
}
