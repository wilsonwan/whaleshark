package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FoundPlace
import io.github.wilsonwan.whaleshark.protocol.SESSION_SEARCH
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.pageTitle
import java.io.Serializable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One project, by its id on each connection that has it. */
internal data class ProjectFilter(
    val id: String,
    val name: String,
    val places: Map<String, String>,
) : Serializable {
    constructor(
        project: JoinedProject
    ) : this(project.id, project.name, project.places.associate { it.machine to it.project.id })
}

internal data class HomeFilter(
    val connection: String? = null,
    val project: ProjectFilter? = null,
) {
    val active
        get() = connection != null || project != null

    fun shows(source: HomeSource) =
        (connection == null || connection == source.id) &&
            (project == null || source.id in project.places)
}

/** Kept above the list, which moves to another place in the window when the phone unfolds. */
internal class HomeView(
    val listState: LazyListState,
    val selection: SessionSelection,
    val scope: CoroutineScope,
    earlier: MutableState<Boolean?>,
    snoozed: MutableState<Boolean>,
    search: MutableState<String?>,
    allMissions: MutableState<Boolean>,
    allThreads: MutableState<Boolean>,
    places: MutableState<List<SessionAt>>,
) {
    /** Null until the person opens or closes it, or until it opened as the only group. */
    var earlier by earlier
    var snoozed by snoozed

    /** Null while there is no search. */
    var search by search
        private set

    var allMissions by allMissions
    var allThreads by allThreads

    /** The sessions of the list as it showed last without a search, from top to bottom. */
    var places by places

    fun search(words: String?) {
        search = words
        allMissions = false
        allThreads = false
    }

    fun toTop() = listState.requestScrollToItem(0)
}

@Composable
internal fun rememberHomeView(): HomeView {
    val listState = rememberLazyListState()
    val selection = retain { SessionSelection() }
    val scope = rememberCoroutineScope()
    val earlier = rememberSaveable { mutableStateOf<Boolean?>(null) }
    val snoozed = rememberSaveable { mutableStateOf(false) }
    val search = rememberSaveable { mutableStateOf<String?>(null) }
    val missions = rememberSaveable { mutableStateOf(false) }
    val threads = rememberSaveable { mutableStateOf(false) }
    val places = retain { mutableStateOf(emptyList<SessionAt>()) }
    return remember(listState) {
        HomeView(listState, selection, scope, earlier, snoozed, search, missions, threads, places)
    }
}

internal class HomeActions(
    val open: (connection: String, session: String, place: FoundPlace?) -> Unit,
    val menu: MutableState<RowMenu?>,
    val filter: (HomeFilter) -> Unit,
    val addProject: (String) -> Unit,
    val openConnection: (String) -> Unit,
    val start: Starter?,
    val openDraft: (connection: String) -> Unit = {},
    val newSession: (() -> Unit)? = null,
    val refresh: Refresh? = null,
    val palette: PaletteActions = PaletteActions(),
    /** Opens a project, at a page of it when that is given. */
    val openMission: (connection: String, id: String, page: String?) -> Unit = { _, _, _ -> },
)

/** [open] draws the new-session composer in the available height. */
internal class Starter(
    val opened: Boolean,
    val toggle: (Boolean) -> Unit,
    val share: Float = if (opened) 1f else 0f,
    val open: @Composable (room: Dp) -> Unit,
)

/**
 * While it connects, a connection keeps the last trouble it had, so that its line does not blink.
 * [MachineState.Idle] is a trouble only while it lasts, and leaves the one before it in place.
 */
@Composable
internal fun Machine.source(): HomeSource {
    val state = state()
    val installs = installs()
    var last by remember(sessions) { mutableStateOf<Trouble?>(null) }
    val trouble =
        if (state is MachineState.Connecting && !state.starting) last
        else trouble(name, state).takeUnless { installs }
    SideEffect { if (state != MachineState.Idle) last = trouble }
    return HomeSource(
        entry.id,
        name,
        icon,
        state,
        shownDirectory(),
        sessions,
        trouble,
        installs,
        serverId,
    )
}

@Composable
internal fun sessionClock(
    sources: List<HomeSource>,
    currentTime: () -> Long = System::currentTimeMillis,
): Long {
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
    frame: Frame,
    sources: List<HomeSource>,
    filter: HomeFilter,
    view: HomeView,
    selected: String?,
    actions: HomeActions,
    opening: Boolean = false,
    /** Whether the first rows show the numbers of their keys. */
    numbered: Boolean = false,
    notice: @Composable () -> Unit = {},
    currentTime: () -> Long = System::currentTimeMillis,
) {
    val now = sessionClock(sources, currentTime)
    val selection = view.selection
    val selecting = selection.selecting
    val start =
        actions.start.takeIf {
            !selecting && (view.search == null || it?.opened == true || !typing())
        }
    val composing = start?.opened == true
    val focus = LocalFocusManager.current
    val several = sources.size > 1
    val shown = sources.filter(filter::shows)
    val searching = !view.search.isNullOrBlank()
    val rows = shown.flatMap { source ->
        key(source.id) {
            remember(source.directory, filter.project, searching) {
                source.directory
                    .sessions(all = searching)
                    .filter {
                        filter.project == null ||
                            it.session.project == filter.project.places[source.id]
                    }
                    .map {
                        HomeRow(
                            source.id,
                            it,
                            withoutFolder =
                                source.directory.project(it.session.project)?.withoutFolder == true,
                        )
                    }
            }
        }
    }
    val search = view.search
    val unsent =
        if (search != null) emptyList()
        else
            shown.filter { source ->
                key(source.id) { source.hasDraft(null, filter.project?.places?.get(source.id)) }
            }
    val across = sources.across()
    val extended =
        sources.filter { SESSION_SEARCH in it.connected?.features.orEmpty() }.map { it.id }.toSet()
    val saved = LocalReading.current.sessionPinOrder
    val pins = remember(sources, saved) { sources.pinOrder(saved) }
    val list =
        remember(rows, now, search, across, extended, pins) {
            homeList(rows, now, search.orEmpty(), across, extended, pins)
        }
    val words = search?.let(::searchWords).orEmpty()
    val further = rememberWordSearch(words, shown, filter)
    val index =
        if (words.isEmpty()) null
        else remember(across, extended) { MissionIndex.of(sources, across, extended) }
    val found = remember(index, words, filter) { index?.find(words, filter) ?: FoundMissions() }
    val sessions =
        if (index == null) emptyList()
        else {
            val archived =
                further.archived(shown, filter).map {
                    it.match(words, it.connection in extended) ?: it
                }
            index.others(searchResults(list.all, archived))
        }
    val inside = index?.let { further.inside(shown, filter).map(it::placed) }.orEmpty()
    val nothing =
        if (index == null) list.all.isEmpty() && unsent.isEmpty()
        else (selecting || found.first == null) && sessions.isEmpty() && inside.isEmpty()
    val byId = sources.associateBy { it.id }
    val onlyEarlier =
        list.waiting.isEmpty() &&
            list.recent.isEmpty() &&
            list.withoutFolder.isEmpty() &&
            list.earlier.isNotEmpty()
    val whole = search == null && !filter.active && sources.all { it.directory.cursor != null }
    SideEffect(onlyEarlier, whole) {
        if (onlyEarlier && whole && view.earlier == null) view.earlier = true
    }
    val showsEarlier = view.earlier ?: onlyEarlier
    val inProject = filter.project != null
    val order =
        if (search == null && !inProject && LocalReading.current.folderOrderMode == "manual")
            rememberFolderOrder(homeProjects(sources, null), sources.mapNotNull { it.connected })
        else null
    val sections = remember(list, order) { list.byFolder(order?.folders.orEmpty()) }
    val other = sections.other
    var folds by rememberSaveable { mutableStateOf(emptyMap<String, Boolean>()) }
    fun expanded(group: FolderSessions) = folds[group.folder.id] ?: showsEarlier
    val displayed =
        when {
            words.isNotEmpty() -> sessions + inside.map { it.home }
            search != null -> list.all
            else -> sections.displayed(inProject, showsEarlier, view.snoozed, ::expanded)
        }
    val places =
        remember(sections, showsEarlier, inProject, folds) {
            val rows =
                if (inProject) list.waiting + list.recent + list.earlier
                else
                    list.waiting +
                        sections.groups.flatMap { group ->
                            if (expanded(group)) group.recent + group.earlier else group.recent
                        } +
                        other.recent +
                        list.withoutFolder +
                        if (showsEarlier) other.earlier else emptyList()
            rows.filter { it.starter == null }.map { it.at }
        }
    SideEffect { if (search == null) view.places = places }
    val numbers =
        if (!numbered || search != null || selecting) emptyMap()
        else places.take(PLACES).withIndex().associate { (index, at) -> at to index + 1 }
    StayAtTop(
        view.listState,
        unsent.firstOrNull()?.draftRowKey
            ?: found.first?.key
            ?: list.waiting.firstOrNull()?.key
            ?: sections.groups.firstOrNull()?.folder?.id
            ?: list.all.firstOrNull()?.key,
    )
    val menu = actions.menu
    val swipes = rememberSwipes(view.listState)
    var filtering by rememberSaveable { mutableStateOf(false) }
    if (filtering)
        ShownOnlySheet(sources, filter, { filtering = false }) {
            actions.filter(it)
            view.toTop()
        }
    val palette = paletteButton(frame, sources, view, actions)
    TabPage(
        frame,
        sessionActions(
            selecting,
            palette,
            if (!composing) selection.headerAction() else null,
            actions.newSession?.let {
                HeaderAction(LineIcons.plus, "New session", "new-session", onClick = it)
            },
            if (search == null)
                filtersAction(sources, filter) {
                    start?.toggle(false)
                    filtering = true
                }
            else null,
            if (search == null)
                HeaderAction(LineIcons.search, "Search", "search") {
                    start?.toggle(false)
                    view.search("")
                }
            else null,
        ),
        search =
            search
                ?.takeUnless { selecting }
                ?.let {
                    HeaderSearch(
                        it,
                        "Search sessions",
                        "session-search",
                        { text ->
                            view.search(text)
                            view.listState.requestScrollToItem(0)
                        },
                        chips = {
                            palette.button(CircleShape)
                            selection.SearchAction()
                            SearchChips(sources, filter) {
                                actions.filter(it)
                                view.listState.requestScrollToItem(0)
                            }
                        },
                    ) {
                        view.search(null)
                    }
                },
        refresh = actions.refresh,
        bottom =
            if (selecting)
                ({
                    SessionSelectionBar(selection, displayed, byId, now, view.scope)
                })
            else start?.let { it.open },
    ) {
        LaunchedEffect(selecting) {
            if (selecting) {
                swipes.open = null
                focus.clearFocus()
            }
        }
        Box(Modifier.weight(1f)) {
            Column(if (composing) Modifier.clearAndSetSemantics {} else Modifier) {
                for (source in sources) key(source.id) {
                    RowFailure(source.sessions?.rowActions)
                    ThreadFailure(source.sessions?.missions?.threads)
                }
                if (search == null) FilterChips(sources, filter, actions.filter)
                ListNotices {
                    for (source in sources) key(source.id) { WaitingListLine(source) }
                    notice()
                }
                if (opening) SlimText("Opening the session…")
                Box(Modifier.weight(1f).testTag("home").endsAboveUndo()) {
                    if (nothing) {
                        if (words.isEmpty() || further.done(words))
                            HomeEmpty(shown, filter, words, actions)
                        if (words.isNotEmpty()) Column { SearchNotes(further.notes) }
                    } else
                        LazyColumn(
                            Modifier.fillMaxSize().testTag("sessions").refreshes(actions.refresh),
                            state = view.listState,
                            contentPadding = PaddingValues(top = 8.dp, bottom = 12.dp),
                        ) {
                            fun rows(rows: List<HomeRow>) =
                                items(rows, { it.key }, { "session" }) { row ->
                                    val source = byId.getValue(row.connection)
                                    SessionItem(
                                        row.row,
                                        source,
                                        now,
                                        selected == row.key,
                                        several,
                                        menu,
                                        swipes = swipes,
                                        starter = row.starter,
                                        reason = row.reason,
                                        number = numbers[row.at].takeIf { row.starter == null },
                                        selection = selection,
                                    ) {
                                        actions.open(source.id, it, null)
                                    }
                                }
                            fun group(title: String, rows: List<HomeRow>) {
                                if (rows.isEmpty()) return
                                item(contentType = "section") { SectionHeading(title) }
                                rows(rows)
                            }
                            fun folded(
                                title: String,
                                tag: String,
                                rows: List<HomeRow>,
                                open: Boolean,
                                toggle: () -> Unit,
                            ) {
                                if (rows.isEmpty()) return
                                item(contentType = "fold") {
                                    FoldedHeading(title, rows.size, open, tag, toggle)
                                }
                                if (open) rows(rows)
                            }
                            if (words.isNotEmpty()) {
                                if (!selecting)
                                    missionResults(
                                        found,
                                        view,
                                        MissionResults(byId, now, selected, several, menu, swipes),
                                        actions,
                                    )
                                group("Sessions", sessions)
                                if (inside.isNotEmpty())
                                    item(contentType = "section") {
                                        SectionHeading("In the conversation")
                                    }
                                items(inside, { it.key }, { "session" }) { found ->
                                    val source = byId.getValue(found.home.connection)
                                    SessionItem(
                                        found.home.row,
                                        source,
                                        now,
                                        false,
                                        several,
                                        menu,
                                        found.place,
                                        swipes,
                                        selection = selection,
                                    ) {
                                        actions.open(source.id, it, found.place)
                                    }
                                }
                                item(contentType = "notes") {
                                    Column { SearchNotes(further.notes) }
                                }
                            } else if (search != null) rows(list.all)
                            else {
                                if (unsent.isNotEmpty()) {
                                    item("unsent", "section") { SectionHeading("Unsent") }
                                    items(unsent, { it.draftRowKey }, { "draft" }) { source ->
                                        StartDraftItem(source, several) {
                                            actions.openDraft(source.id)
                                        }
                                    }
                                }
                                group("Needs you", list.waiting)
                                if (filter.project != null) {
                                    group("Recent", list.recent + list.earlier)
                                    group("Snoozed", list.snoozed)
                                } else {
                                    val names =
                                        sections.groups.groupingBy { it.folder.name }.eachCount()
                                    for (section in sections.groups) {
                                        val folder = section.folder
                                        val name =
                                            if (names.getValue(folder.name) == 1) folder.name
                                            else
                                                "${folder.name} · ${folder.computers(sources)} · ${folder.places.first().project.data.path.marked()}"
                                        item(contentType = "section") {
                                            SectionHeading(
                                                name,
                                                Modifier.testTag("session-folder-${folder.id}"),
                                            )
                                        }
                                        rows(section.recent)
                                        folded(
                                            "Earlier",
                                            "earlier-${folder.id}",
                                            section.earlier,
                                            expanded(section),
                                        ) {
                                            folds = folds + (folder.id to !expanded(section))
                                        }
                                    }
                                    group("Recent", other.recent)
                                    group("Without a folder", list.withoutFolder)
                                    folded("Earlier", "earlier", other.earlier, showsEarlier) {
                                        view.earlier = !showsEarlier
                                    }
                                    folded("Snoozed", "snoozed", list.snoozed, view.snoozed) {
                                        view.snoozed = !view.snoozed
                                    }
                                }
                            }
                        }
                    SessionAnnouncements(list, view.listState, selected)
                }
                NotUpToDate(shown)
            }
            if (start != null)
                Shade(composing, start.share) {
                    focus.clearFocus()
                    start.toggle(false)
                }
        }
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
internal fun ListNotices(content: @Composable () -> Unit) {
    BoxWithConstraints {
        Column(Modifier.heightIn(max = maxHeight / 2).verticalScroll(rememberScrollState())) {
            content()
        }
    }
}

@Composable
private fun NotUpToDate(sources: List<HomeSource>) {
    val last = sources.filter { it.last }
    if (last.isEmpty()) return
    val answered = sources.any { it.directory.cursor != null }
    val names = if (answered) " · " + last.joinToString { it.name } else ""
    SlimText("Not up to date$names")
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

/**
 * Fades what stands behind the open message box out toward it. The box closes when the person taps
 * there.
 */
@Composable
private fun Shade(shown: Boolean, alpha: Float, close: () -> Unit) {
    val color = MaterialTheme.colorScheme.surfaceBright
    Box(
        Modifier.fillMaxSize()
            .drawBehind {
                drawRect(
                    Brush.verticalGradient(
                        0f to color.copy(alpha = LIGHTEST_SHADE),
                        SHADE_END to color,
                    ),
                    alpha = alpha,
                )
            }
            .then(
                if (shown)
                    Modifier.testTag("shade").pointerInput(Unit) {
                        detectTapGestures { close() }
                    }
                else Modifier
            )
    )
}

private const val LIGHTEST_SHADE = 0.1f
private const val SHADE_END = 0.95f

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
        val project = filter.project?.name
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

@Composable
private fun HomeEmpty(
    sources: List<HomeSource>,
    filter: HomeFilter,
    search: String,
    actions: HomeActions,
) {
    val known = sources.filter { it.directory.cursor != null }
    val project = filter.project?.name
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
                    "Nothing has “$search” in it" +
                        if (filter.active) " with this filter." else ".",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            project != null -> Quiet(LineIcons.messagesSquare, "No sessions in $project.")
            known.isEmpty() && sources.any { it.installs } -> Unit
            known.isEmpty() ->
                if (sources.none { it.trouble != null || it.state is MachineState.NotInstalled })
                    Quiet(LineIcons.refreshCw, "Connecting…")
                else {
                    Quiet(
                        LineIcons.messagesSquare,
                        "Sessions appear here when a connection works.",
                    )
                    val first = sources.first {
                        it.trouble != null || it.state is MachineState.NotInstalled
                    }
                    Action("Open ${first.name}", "home-connection", look = Look.FILLED) {
                        actions.openConnection(first.id)
                    }
                }
            withoutProjects -> {
                val source = known.first()
                Quiet(
                    LineIcons.folder,
                    "Add a folder on ${source.name} to start a session.",
                )
                Action("Add a folder", "first-project", look = Look.FILLED) {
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
        AppArt(120.dp)
        Text(
            "Welcome to Whaleshark",
            style = pageTitle.copy(fontSize = 26.sp, lineHeight = 32.sp),
            textAlign = TextAlign.Center,
        )
        Text(
            "Connect this phone to the computer your agents run on, to follow and steer their sessions from here.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Action(
            "Connect manually",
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
private fun SessionAnnouncements(
    list: HomeList,
    state: LazyListState,
    selected: String?,
) {
    val conversation by rememberUpdatedState(selected)
    val host = LocalFloatingPlace.current?.announcements ?: return
    val current by rememberUpdatedState(list)
    LaunchedEffect(state, host) {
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
}

@Composable
private fun WaitingListLine(source: HomeSource) {
    val changes = source.sessions?.listChanges ?: return
    val entries = changes.waiting
    if (entries.isEmpty() && (source.connected != null || !changes.available)) return
    val status =
        when (source.state) {
            is MachineState.Connecting,
            is MachineState.Reconnecting -> "Reconnecting"
            is MachineState.Connected -> "Connected"
            else -> "Disconnected"
        }
    val count = if (entries.size == 1) "1 change waiting" else "${entries.size} changes waiting"
    val message = "${source.name} · $status · $count"
    if (entries.isEmpty()) {
        SlimText(message)
        return
    }
    var inspecting by remember { mutableStateOf(false) }
    SlimLine(message, "Review", "waiting-list-${source.id}", announced = true, maxLines = 4) {
        inspecting = true
    }
    if (inspecting)
        Sheet("Waiting changes on ${source.name}", { inspecting = false }) {
            LazyColumn(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
                items(entries) { change ->
                    val title =
                        source.directory
                            .session(change.session)
                            ?.let(source.directory::sessionRow)
                            ?.isolatedTitle ?: change.session
                    val until =
                        change.until?.let {
                            if (it == io.github.wilsonwan.whaleshark.protocol.UNTIL_WOKEN)
                                "Until I wake it"
                            else rememberTimeWords().day(it, System.currentTimeMillis())
                        }
                    SlimLine(
                        "${change.action.label} · $title",
                        "Cancel",
                        "cancel-${change.property}-${change.session}",
                        change.action.icon,
                        enabled = changes.dispatching != change,
                        under = until,
                    ) {
                        changes.cancel(change)
                    }
                }
            }
        }
}
