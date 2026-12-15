package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The id of a project is its own only within its connection. */
internal data class ProjectFilter(val connection: String, val project: String)

internal data class HomeFilter(
    val connection: String? = null,
    val project: ProjectFilter? = null,
    val waiting: Boolean = false,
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
) {
    var filtering by filtering
    var snoozed by snoozed
}

@Composable
internal fun rememberHomeView(): HomeView {
    val listState = rememberLazyListState()
    val filtering = rememberSaveable { mutableStateOf(false) }
    val snoozed = rememberSaveable { mutableStateOf(false) }
    return remember(listState) { HomeView(listState, filtering, snoozed) }
}

internal class HomeActions(
    val open: (connection: String, session: String) -> Unit,
    val filter: (HomeFilter) -> Unit,
    val archives: (String) -> Unit,
    val fix: (connection: String, Trouble) -> Unit,
    val connections: () -> Unit,
    val addProject: (String) -> Unit,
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

@Composable
internal fun HomePane(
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
    val list = remember(rows, filter.waiting, now) { homeList(rows, filter.waiting, now) }
    val byId = sources.associateBy { it.id }
    StayAtTop(view.listState, list.rows.firstOrNull()?.key)
    Column(Modifier.fillMaxSize().testTag("home")) {
        Header("Whaleshark") {
            IconAction(
                LineIcons.funnel,
                "Filter",
                "filter",
                tint =
                    if (filter.active) MaterialTheme.colorScheme.primary
                    else LocalContentColor.current,
            ) {
                view.filtering = true
            }
        }
        for (source in sources) key(source.id) { RowFailure(source.sessions?.rowActions) }
        FilterChips(sources, filter, list.waiting, actions.filter)
        TroubleLine(shown, actions)
        notice()
        if (opening) SlimText("Opening the session…")
        Box(Modifier.fillMaxSize()) {
            if (list.rows.isEmpty() && list.snoozed.isEmpty()) HomeEmpty(shown, filter, actions)
            else
                LazyColumn(
                    Modifier.fillMaxSize().testTag("sessions"),
                    state = view.listState,
                    contentPadding = PaddingValues(bottom = 24.dp),
                ) {
                    val item: @Composable (HomeRow) -> Unit = { row ->
                        val source = byId.getValue(row.connection)
                        SessionItem(row.row, source, now, selected == row.key, several) {
                            actions.open(source.id, it)
                        }
                    }
                    items(list.rows, { it.key }, { "session" }) { item(it) }
                    if (list.snoozed.isNotEmpty()) {
                        item(contentType = "section") {
                            SnoozedHeading(list.snoozed.size, view.snoozed) {
                                view.snoozed = !view.snoozed
                            }
                        }
                        if (view.snoozed)
                            items(list.snoozed, { it.key }, { "session" }) { item(it) }
                    }
                }
            SessionAnnouncements(list, view.listState, selected)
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

@Composable
private fun TroubleLine(sources: List<HomeSource>, actions: HomeActions) {
    val troubled = sources.filter { it.trouble != null }
    val color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    if (troubled.size > 1)
        SlimLine(
            "${troubled.size} connections need attention",
            "Show",
            "trouble",
            LineIcons.triangleAlert,
            color,
            announced = true,
            onClick = actions.connections,
        )
    else
        troubled.singleOrNull()?.let { source ->
            val trouble = checkNotNull(source.trouble)
            SlimLine(
                trouble.text,
                trouble.action,
                "trouble",
                LineIcons.triangleAlert,
                color,
                announced = true,
            ) {
                actions.fix(source.id, trouble)
            }
        }
}

@Composable
private fun FilterChips(
    sources: List<HomeSource>,
    filter: HomeFilter,
    waiting: Int,
    change: (HomeFilter) -> Unit,
) {
    if (waiting == 0 && !filter.active && !filter.waiting) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        if (waiting > 0 || filter.waiting)
            Chip(
                if (waiting == 1) "1 needs you" else "$waiting need you",
                "waiting",
                icon = {
                    Icon(
                        LineIcons.needsYou,
                        contentDescription = null,
                        Modifier.size(14.dp),
                        tint = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
                    )
                },
                selected = filter.waiting,
            ) {
                change(filter.copy(waiting = !filter.waiting))
            }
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
            .padding(horizontal = 16.dp),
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
private fun HomeEmpty(sources: List<HomeSource>, filter: HomeFilter, actions: HomeActions) {
    val known = sources.filter { it.directory.cursor != null }
    val project = filter.project?.name(sources)
    val withoutProjects =
        known.size == sources.size && known.all { it.directory.projects().isEmpty() }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        when {
            filter.waiting -> Quiet(LineIcons.circleCheck, "No session needs you.")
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
            else ->
                Quiet(LineIcons.messagesSquare, "No sessions yet. Start one with the plus button.")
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
            (rows + snoozed)
                .find { it.key == key }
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
                    for (item in next.rows) {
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
