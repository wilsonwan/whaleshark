package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.MainScope

@Composable
internal fun Confirm(message: String, label: String, dismiss: () -> Unit, confirm: () -> Unit) {
    CoverConversation()
    AlertDialog(
        onDismissRequest = dismiss,
        text = { Text(message, Modifier.verticalScroll(rememberScrollState())) },
        confirmButton = { Action(label, "confirm", look = Look.FILLED, onClick = confirm) },
        dismissButton = { Action("Cancel", "cancel", onClick = dismiss) },
    )
}

private const val NARROW_WINDOW = 600

/** The page between sending the first message and the conversation. */
private const val STARTING = "starting"

private fun slide(forward: Boolean): ContentTransform {
    fun offset(width: Int) = width / 10 * if (forward) 1 else -1
    return slideInHorizontally(tween(220)) { offset(it) } togetherWith
        (fadeOut(tween(120)) + slideOutHorizontally(tween(220)) { -offset(it) })
}

private val cutRoots = Place.entries.map { "$it" } + "home"

/**
 * Whether going between two pages, by their routes, slides. The tabs, the session list and a
 * session cut from one to another; every other page slides.
 */
internal fun slides(from: Any, to: Any): Boolean {
    fun cut(route: Any) = route in cutRoots || route is String && route.startsWith("session/")
    return !(cut(from) && cut(to))
}

private val still = EnterTransition.None togetherWith ExitTransition.None

internal fun replacementSession(
    route: String,
    stack: List<String>,
    machine: String?,
    session: String?,
) = session?.takeIf {
    machine != null &&
        route.startsWith("session/") &&
        route !in stack &&
        stack.lastOrNull() == "session/$machine/$it"
}

/** The tab [route] belongs to: a tab's root route names it, and other routes sit on [fallback]. */
internal fun placeOfRoute(route: String, fallback: Place): Place =
    when (route) {
        "home" -> Place.SESSIONS
        else -> Place.entries.find { "$it" == route } ?: fallback
    }

internal data class DisplayedEntry(val target: Boolean, val blocking: Boolean)

/**
 * The route the bar should follow: a cut page that is leaving still covers the one coming in, so it
 * wins until it leaves composition; otherwise the target once NavDisplay has composed it, else the
 * last route the bar followed.
 */
internal fun displayedRoute(
    target: String,
    entries: Map<String, DisplayedEntry>,
    last: String,
): String {
    entries.entries
        .lastOrNull { it.value.blocking }
        ?.let {
            return it.key
        }
    if (entries[target]?.target == true) return target
    return last
}

/** Whether [to] is a pop of [from], as NavDisplay decides it. */
internal fun pops(from: List<String>, to: List<String>): Boolean {
    if (from.isEmpty() || to.isEmpty() || from.first() != to.first()) return false
    if (to.size > from.size) return false
    val diverging = to.indices.firstOrNull { to[it] != from[it] }
    return diverging == null && to.size != from.size
}

/**
 * Whether the page at [route] sits above the tab bar on a narrow window. Settings and every page in
 * it cover the bar, and so does a session when [fullScreenSessions].
 */
internal fun showsPlaces(route: String, fullScreenSessions: Boolean): Boolean =
    when {
        route == SETTINGS || route.startsWith(IN_SETTINGS) || route == NOTIFICATION_SETUP -> false
        route == STARTING || route.startsWith("session/") -> !fullScreenSessions
        else -> true
    }

private const val SETTINGS = "page/settings"
private const val IN_SETTINGS = "settings/"
private const val NOTIFICATION_SETUP = "notification-setup"

/** The pages about one connection, which close when it is gone. */
private val connectionPages = setOf("connection", "edit", "server", "help")

@Composable
internal fun ShellScreen(shell: Shell) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle.currentStateFlow
    val activity = LocalActivity.current as? MainActivity
    val window = LocalWindowInfo.current
    val machines by shell.machines.collectAsState()
    val message by shell.message.collectAsState()
    var place by rememberSaveable { mutableStateOf(Place.SESSIONS) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var session by rememberSaveable { mutableStateOf<String?>(null) }
    var over by rememberSaveable { mutableStateOf<String?>(null) }
    var pages by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var subject by rememberSaveable { mutableStateOf<String?>(null) }
    var only by rememberSaveable { mutableStateOf<String?>(null) }
    var composing by rememberSaveable { mutableStateOf(false) }
    var composingOn by rememberSaveable { mutableStateOf<String?>(null) }
    var refusal by rememberSaveable { mutableStateOf<Refusal?>(null) }
    var listHidden by rememberSaveable { mutableStateOf(false) }
    val homeView = rememberHomeView()
    val sheet = rememberSideSheet()
    val watch = activity?.watch
    val opening = watch?.opening?.collectAsState()?.value
    var pending by rememberSaveable { mutableStateOf<String?>(null) }
    val foreground by lifecycle.collectAsState()
    val currentMachine = machines?.find { it.entry.id == selected }
    val working =
        machines
            ?.filter { key(it.entry.id) { it.state() } is MachineState.Connected }
            ?.firstOrNull()
    val subjectMachine =
        machines?.find { it.entry.id == subject }
            ?: currentMachine
            ?: working
            ?: machines?.firstOrNull()
    val source = currentMachine?.sessions
    fun bare() = over == null && place == Place.SESSIONS && pages.isEmpty() && !composing
    val uncovered =
        window.isWindowFocused &&
            foreground == Lifecycle.State.RESUMED &&
            activity?.covers == 0 &&
            source?.page == null &&
            bare()
    val screen =
        if (uncovered && currentMachine != null)
            session?.let { NoticeDestination(currentMachine.entry.id, it) }
        else null
    DisposableEffect(watch, screen) {
        watch?.screen(screen)
        onDispose { watch?.screen(null) }
    }
    fun openSession(machine: Machine, id: String) {
        pending = null
        over = null
        composing = false
        pages = emptyList()
        place = Place.SESSIONS
        selected = machine.entry.id
        session = id
        machine.sessions?.let { sessions ->
            sessions.selected.value = id
            sessions.reads.open(id) {
                sessions.page?.store?.session != id &&
                    window.isWindowFocused &&
                    lifecycle.value == Lifecycle.State.RESUMED &&
                    activity?.covers == 0 &&
                    shell.machines.value.orEmpty().any { it.sessions === sessions } &&
                    selected == machine.entry.id &&
                    session == id &&
                    bare()
            }
        }
    }
    fun go(next: Place) {
        pending = null
        if (next == place && next == Place.SESSIONS && pages.isEmpty())
            homeView.listState.requestScrollToItem(0)
        pages = emptyList()
        composing = false
        place = next
    }
    fun show(vararg next: String, connection: String? = null) {
        pending = null
        if (connection != null) subject = connection
        composing = false
        pages = next.toList()
    }
    LaunchedEffect(machines, subject, pages) {
        val saved = machines?.map { it.entry.id } ?: return@LaunchedEffect
        if (subject !in saved) pages = pages.takeWhile { it !in connectionPages }
        if (selected != null && selected !in saved) {
            selected = null
            session = null
            over = null
            pending = null
        }
    }
    if (watch != null) {
        NotificationPermission(activity)
        LaunchedEffect(opening, machines) {
            val request = opening ?: return@LaunchedEffect
            val all = machines ?: return@LaunchedEffect
            if (!watch.opening.compareAndSet(request, null)) return@LaunchedEffect
            val target = request.target
            val machine = all.find { it.entry.id == target?.machine }
            machine?.sessions?.closePage()
            selected = machine?.entry?.id
            session = null
            pending = target?.session.takeIf { machine != null }
            over = null
            composing = false
            pages = emptyList()
            sheet.open = false
            place = Place.SESSIONS
        }
    }
    if (pending != null && source != null) {
        val state by source.link.state.collectAsState()
        val activityState by source.link.directory.activity.collectAsState()
        LaunchedEffect(source, state, activityState, pending, uncovered) {
            val id = pending ?: return@LaunchedEffect
            if (!uncovered || source.connection == null || !activityState.current)
                return@LaunchedEffect
            pending = null
            if (EntityKey("session", id) in source.link.directory.snapshot.value.entities)
                openSession(currentMachine, id)
            else shell.message.value = "This session no longer exists."
        }
    }
    val permission =
        rememberLauncherForActivityResult(remember { RequestPermission() }) { granted ->
            if (!granted) shell.message.value = LAN_REFUSED
            shell.pendingPermission.value?.let(shell::connect)
            shell.pendingPermission.value = null
            activity?.refreshNotifications()
        }
    val connect: (MachineEntry) -> Unit = { entry ->
        if (Build.VERSION.SDK_INT >= 37 && shell.needsPermission(entry)) {
            shell.pendingPermission.value = entry.id
            permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
        } else shell.connect(entry.id)
    }
    val addState by shell.addState.collectAsState()
    LaunchedEffect(addState) {
        val saved = addState as? AddState.Saved ?: return@LaunchedEffect
        if (shell.addState.compareAndSet(saved, AddState.Idle)) {
            pending = null
            pages = emptyList()
            place = Place.SESSIONS
            over = null
            composing = false
            session = null
            subject = saved.entry.id
            connect(saved.entry)
        }
    }
    if (watch != null) {
        val prompts by shell.prompts.pending.collectAsState()
        val localRequest by shell.pendingPermission.collectAsState()
        val ready =
            uncovered &&
                session == null &&
                pending == null &&
                prompts.isEmpty() &&
                localRequest == null &&
                addState == AddState.Idle &&
                opening == null &&
                watch.connectedOnce &&
                watch.setup?.shown == false
        if (ready) SideEffect { over = NOTIFICATION_SETUP }
    }
    val archived = machines?.find { it.sessions?.archives?.showing == true }
    val page = pages.lastOrNull()
    val back: () -> Unit = {
        pending = null
        when {
            page == "projects" && subjectMachine?.sessions?.projects?.back() == true -> Unit
            page != null -> pages = pages.dropLast(1)
            place == Place.FORGE && subjectMachine?.sessions?.forge?.back() == true -> Unit
            place != Place.SESSIONS -> place = Place.SESSIONS
            over != null -> over = null
            session != null -> session = null
            else -> archived?.sessions?.archives?.close()
        }
    }
    val start = (activity?.application as? WhalesharkApp)?.start
    val backToSessions = start?.backToSessions == true
    LaunchedEffect(backToSessions) {
        if (backToSessions) {
            start.wentBackToSessions()
            go(Place.SESSIONS)
        }
    }
    val dialogs = retain { ServerDialogs() }
    val usage = retain { UsageState() }
    LaunchedEffect(machines) {
        machines?.let { all ->
            usage.keepOnly(all.mapNotNull { m -> m.sessions?.let { m.entry.id to it } }.toMap())
        }
    }
    var identified by rememberSaveable { mutableStateOf<String?>(null) }
    val all = machines
    val app = activity?.application as? WhalesharkApp
    val forgeOverview = app?.forge ?: retain { ForgeOverview(MainScope(), null) }
    CompositionLocalProvider(
        LocalSessionIcon provides (app?.sessionIcon ?: LocalSessionIcon.current),
        LocalPhoneSettings provides (app?.phone ?: LocalPhoneSettings.current),
        LocalReading provides (app?.reading ?: LocalReading.current),
        LocalVoice provides (app?.voice ?: LocalVoice.current),
        LocalStart provides (app?.start ?: LocalStart.current),
    ) {
        Surface(Modifier.fillMaxSize()) {
            if (all != null)
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val wide by rememberUpdatedState(maxWidth >= NARROW_WINDOW.dp)
                    val everyMachine by rememberUpdatedState(all)
                    val machine by rememberUpdatedState(all.find { it.entry.id == selected })
                    val about by rememberUpdatedState(subjectMachine)
                    val chosen by rememberUpdatedState(all.find { it.entry.id == subject })
                    val sessions = machine?.sessions
                    val opened = if (machine != null) session else null
                    val sessionPages = remember { mutableStateListOf<String>() }
                    val removed = sessions?.removedWithProject
                    LaunchedEffect(removed) {
                        if (sessions == null || removed == null) return@LaunchedEffect
                        sessions.removedWithProject = null
                        if (session != removed.session) return@LaunchedEffect
                        session = null
                        shell.message.value =
                            "The project ${removed.projectName.marked()} was removed."
                    }
                    val held = opened ?: sessionPages.lastOrNull()
                    if (sessions != null && held != null) {
                        RetainedEffect(sessions, held) {
                            sessions.selected.value = held
                            onRetire { sessions.selected.compareAndSet(held, null) }
                        }
                    }
                    val started = sessions?.newSession
                    LaunchedEffect(started, started?.destination, started?.pending, over) {
                        if (over != null) sessions?.closePage()
                        if (over != STARTING || started == null || machine?.sessions !== sessions)
                            return@LaunchedEffect
                        val destination = started.destination
                        if (destination != null) {
                            session = destination
                            over = null
                        } else if (started.pending == null) {
                            over = null
                            composing = true
                        }
                    }
                    val panel = chosen?.server
                    val probes =
                        page == "server" ||
                            page == "connection" && key(panel) { chosen?.state() }.needsServerCard()
                    if (panel != null && probes) {
                        RetainedEffect(panel) {
                            panel.send(ServerCommand.OPEN, panel.current())
                            onRetire {}
                        }
                    }
                    LaunchedEffect(panel, page) {
                        if (page == "server" && chosen != null && panel == null)
                            pages = pages.dropLast(1)
                    }
                    val drafting = all.find {
                        it.entry.id == composingOn &&
                            (composing || it.sessions?.newSession?.draft?.empty == false)
                    }
                    val starting = drafting ?: startingMachine(all, only, selected)
                    val showStart = wide && bare() && opened == null && pending == null
                    val form = starting?.sessions?.newSession.takeIf { composing || showStart }
                    if (form != null) {
                        RetainedEffect(form) {
                            form.restore(starting?.project?.value)
                            onRetire { form.close() }
                        }
                    }
                    fun compose(machine: Machine) {
                        pending = null
                        composingOn = machine.entry.id
                        pages = emptyList()
                        place = Place.SESSIONS
                        over = null
                        session = null
                        composing = true
                    }
                    if (activity != null)
                        TakeShared(
                            (activity.application as WhalesharkApp).sharing,
                            starting,
                            ::compose,
                        )
                    val sources = all.map { key(it.entry.id) { it.source() } }
                    val nextRequest by
                        rememberUpdatedState(
                            if (opened == null && (!wide || !bare() || pending != null)) null
                            else
                                nextRequestAction(
                                    sources,
                                    currentMachine,
                                    opened,
                                    shell,
                                    compact = !listHidden && maxWidth < 720.dp,
                                ) { target, id ->
                                    if (
                                        bare() &&
                                            pending == null &&
                                            selected == currentMachine?.entry?.id &&
                                            session == opened
                                    )
                                        openSession(target, id)
                                }
                        )
                    val half = this.maxWidth / 2 - railWidth()
                    fun tab(next: Place) {
                        if (!wide)
                            when (next) {
                                Place.SESSIONS -> {
                                    session = null
                                    over = null
                                    archived?.sessions?.archives?.close()
                                }
                                Place.FORGE -> about?.sessions?.forge?.close()
                                else -> Unit
                            }
                        go(next)
                    }
                    fun frameAt(at: Place) =
                        Frame(
                            at,
                            half.takeIf { wide },
                            sheet,
                            sources.any { it.trouble != null },
                            ::tab,
                        )
                    val frame = frameAt(place)
                    val latestFrame = rememberUpdatedState(frame)
                    fun connectionActions(
                        vararg under: String,
                        opening: () -> Unit = {},
                    ): ConnectionActions {
                        fun open(id: String) {
                            opening()
                            show(*under, "connection", connection = id)
                        }
                        return ConnectionActions(
                            ::open,
                            {
                                opening()
                                show(*under, "add")
                            },
                        ) { id, trouble ->
                            if (trouble.connects)
                                all.find { it.entry.id == id }?.let { connect(it.entry) }
                            else open(id)
                        }
                    }
                    val starter =
                        starting?.sessions?.let { own ->
                            fun open() {
                                if (!own.newSession.shown)
                                    own.newSession.open(starting.project.value)
                                compose(starting)
                            }
                            Starter(
                                composing,
                                { if (it) open() else composing = false },
                            ) { room ->
                                key(own) {
                                    StartComposer(
                                        starting,
                                        own,
                                        all.filter { it.sessions != null },
                                        room,
                                        StartActions(
                                            { other, project ->
                                                other.sessions
                                                    ?.newSession
                                                    ?.takeOver(
                                                        own.newSession,
                                                        starting.name,
                                                        project,
                                                    )
                                                compose(other)
                                            },
                                            { show("projects", connection = starting.entry.id) },
                                            {
                                                selected = starting.entry.id
                                                session = null
                                                composingOn = starting.entry.id
                                                composing = false
                                                over = STARTING
                                            },
                                            { composing = false },
                                            ::open,
                                        ),
                                        composing,
                                        wide,
                                    )
                                }
                            }
                        }
                    val latestStarter = rememberUpdatedState(starter)
                    val gettingStarted = showsGettingStarted(all)
                    val home: @Composable (Frame) -> Unit = { homeFrame ->
                        val showing = archived
                        if (gettingStarted)
                            TabPage(homeFrame) {
                                GettingStarted(all, { show("add") }, { show("scan") }) {
                                    page,
                                    connection ->
                                    show(page, connection = connection)
                                }
                            }
                        else if (all.isEmpty())
                            TabPage(homeFrame) { StartScreen({ show("add") }, { show("scan") }) }
                        else if (showing?.sessions != null)
                            key(showing.sessions) {
                                ArchivePane(
                                    showing.source(),
                                    all.size > 1,
                                    opened.takeIf { selected == showing.entry.id },
                                    {
                                        ConnectionChip(
                                            all,
                                            showing,
                                            Modifier.padding(
                                                start = 16.dp,
                                                top = 8.dp,
                                                end = 16.dp,
                                            ),
                                        ) { id ->
                                            showing.sessions.archives.close()
                                            all.find { it.entry.id == id }
                                                ?.sessions
                                                ?.archives
                                                ?.open()
                                        }
                                    },
                                ) {
                                    openSession(showing, it)
                                }
                            }
                        else {
                            val filter =
                                HomeFilter(
                                    only?.takeIf { id -> all.any { it.entry.id == id } },
                                    all.firstNotNullOfOrNull { choice ->
                                        key(choice.entry.id) {
                                            choice.project.collectAsState().value?.let {
                                                ProjectFilter(choice.entry.id, it)
                                            }
                                        }
                                    },
                                )
                            fun find(id: String) = all.find { it.entry.id == id }
                            HomePane(
                                homeFrame,
                                sources,
                                filter,
                                homeView,
                                opened?.let { "$selected/$it" },
                                HomeActions(
                                    open = { id, session ->
                                        find(id)?.let { openSession(it, session) }
                                    },
                                    filter = { next ->
                                        only = next.connection
                                        for (choice in all) choice.project.value =
                                            next.project
                                                ?.takeIf { it.connection == choice.entry.id }
                                                ?.project
                                    },
                                    archives = { find(it)?.sessions?.archives?.open() },
                                    addProject = { show("projects", connection = it) },
                                    start = starter.takeUnless { wide },
                                    newSession =
                                        if (wide && opened != null && starter != null)
                                            ({ starter.toggle(true) })
                                        else null,
                                ),
                                opening = pending != null,
                                notice = {
                                    if (activity != null)
                                        SharedLine((activity.application as WhalesharkApp).sharing)
                                    if (activity != null)
                                        UpdateLine((activity.application as WhalesharkApp).updates)
                                    if (activity != null)
                                        NotificationLine(activity) { event ->
                                            refusal = event
                                            show("notifications")
                                        }
                                },
                            )
                        }
                    }
                    val inSettings = pages.firstOrNull() == "settings"
                    fun openArchive() {
                        listHidden = false
                        go(Place.SESSIONS)
                        sources
                            .filter { it.sessions != null }
                            .maxByOrNull { it.directory.archivedCount() ?: 0 }
                            ?.sessions
                            ?.archives
                            ?.open()
                    }
                    val settingsList: @Composable () -> Unit = {
                        SettingsScreen(
                            pages.getOrNull(1),
                            about,
                            all.size,
                            { pages = emptyList() },
                        ) { next ->
                            refusal = null
                            when (next) {
                                "projects",
                                "agents" -> show(next)
                                "archived" -> {
                                    pages = emptyList()
                                    openArchive()
                                }
                                else -> show("settings", next)
                            }
                        }
                    }
                    val listOutside = wide && (place == Place.SESSIONS || inSettings)
                    val sessionList = listOutside && !inSettings
                    val listToggle: @Composable () -> Unit = {
                        RoundAction(
                            if (listHidden) LineIcons.panelLeftOpen else LineIcons.panelLeftClose,
                            if (listHidden) "Show session list" else "Hide session list",
                            "toggle-session-list",
                        ) {
                            listHidden = !listHidden
                        }
                    }
                    val beside = wide && !listOutside && pages.isNotEmpty()
                    val stack: List<String> =
                        Place.entries.filter { it != Place.SESSIONS && it != place }.map { "$it" } +
                            listOfNotNull(
                                "home",
                                archived?.let { "archive/${it.entry.id}" },
                                opened
                                    ?.takeIf { wide || !composing }
                                    ?.let { "session/$selected/$it" },
                                over,
                            ) +
                            listOfNotNull("$place".takeIf { place != Place.SESSIONS }) +
                            if (beside) emptyList()
                            else
                                pages.mapIndexed { index, it ->
                                    if (inSettings && index > 0) "$IN_SETTINGS$it" else "page/$it"
                                }
                    val latestStack = rememberUpdatedState(stack)
                    val lastStack = remember { arrayOf(stack) }
                    val lastPop = remember { arrayOf(false) }
                    if (lastStack[0] != stack) {
                        lastPop[0] = pops(lastStack[0], stack)
                        lastStack[0] = stack
                    }
                    val latestPop = rememberUpdatedState(lastPop[0])
                    val entries = remember { mutableStateMapOf<String, DisplayedEntry>() }
                    val blockingRoutes = remember { mutableSetOf<String>() }
                    val lastTop = remember { arrayOf(stack.last()) }
                    val fullScreenSessions = LocalPhoneSettings.current.fullScreenSessions
                    fun placed(route: String) =
                        !wide &&
                            showsPlaces(route, fullScreenSessions) &&
                            !(composing && (route == "home" || route.startsWith("archive/")))
                    var barHeight by remember { mutableStateOf(0.dp) }
                    val density = LocalDensity.current
                    fun move(from: Scene<String>, to: Scene<String>, forward: Boolean) =
                        if (
                            wide ||
                                !slides(
                                    from.entries.last().contentKey,
                                    to.entries.last().contentKey,
                                )
                        )
                            still
                        else slide(forward)
                    val pageOf: @Composable (String) -> Unit = { route ->
                        val subjected = if (route in connectionPages) chosen else about
                        val choose: @Composable () -> Unit = {
                            if (subjected != null)
                                ConnectionChip(
                                    all,
                                    subjected,
                                    Modifier.padding(start = 16.dp, top = 8.dp, end = 16.dp),
                                ) {
                                    subject = it
                                }
                        }
                        if (route == "settings")
                            if (wide)
                                Page(null, null) { Quiet(LineIcons.settings, "Choose a setting.") }
                            else settingsList()
                        else
                            SettingsPage(
                                route,
                                shell,
                                all,
                                subjected,
                                dialogs,
                                back.takeIf { !wide || !inSettings || pages.size > 2 },
                                back,
                                choose,
                                { subject = it },
                                connect,
                                { identified = it },
                                { pages = pages + it },
                                {
                                    subject = it
                                    pages = pages.dropLast(1) + "connection"
                                },
                                { pages = pages.dropLast(1) },
                                { leaveConnections ->
                                    ConnectionsPage(
                                        sources,
                                        all,
                                        dialogs,
                                        leaveConnections,
                                        connectionActions("settings", "connections"),
                                    )
                                },
                                {
                                    NotificationScreen(
                                        checkNotNull(activity),
                                        false,
                                        refusal,
                                        back.takeIf { !wide || !inSettings },
                                    )
                                },
                            )
                    }
                    SideSheet(
                        sheet,
                        wide,
                        {
                            SideMenu(
                                sources,
                                all,
                                dialogs,
                                SideMenuActions(
                                    {
                                        sheet.open = false
                                        show(it)
                                    },
                                    {
                                        sheet.open = false
                                        openArchive()
                                    },
                                    connectionActions { sheet.open = false },
                                ),
                            )
                        },
                    ) {
                        Column(
                            Modifier.fillMaxSize()
                                .background(MaterialTheme.colorScheme.surfaceDim)
                                .windowInsetsPadding(
                                    WindowInsets.safeDrawing.only(
                                        WindowInsetsSides.Top + WindowInsetsSides.Horizontal
                                    )
                                )
                        ) {
                            for (choice in all) choice.sessions?.watching?.let {
                                if (!it.menu) WatchFailure(it)
                            }
                            message?.let { text ->
                                Row(
                                    Modifier.padding(start = 16.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text,
                                        Modifier.weight(1f),
                                        color = MaterialTheme.colorScheme.error,
                                    )
                                    IconAction(LineIcons.x, "Dismiss", "dismiss") {
                                        shell.message.value = null
                                    }
                                }
                            }
                            Box(Modifier.weight(1f)) {
                                Row(Modifier.fillMaxSize()) {
                                    if (wide) PlaceRail(frame)
                                    if (sessionList)
                                        AnimatedVisibility(
                                            visible = !listHidden,
                                            enter = expandHorizontally(tween(220), Alignment.End),
                                            exit = shrinkHorizontally(tween(220), Alignment.End),
                                        ) {
                                            Box(
                                                Modifier.width(half + paneGap).opens(sheet) {
                                                    listHidden = true
                                                }
                                            ) {
                                                Box(Modifier.padding(end = paneGap * 2)) {
                                                    home(frame)
                                                }
                                                Box(
                                                    Modifier.align(Alignment.CenterEnd)
                                                        .width(paneGap * 2)
                                                        .height(60.dp)
                                                        .testTag("session-list-grip")
                                                        .padding(horizontal = 1.5.dp)
                                                        .background(
                                                            MaterialTheme.colorScheme
                                                                .onSurfaceVariant
                                                                .copy(alpha = 0.4f),
                                                            CircleShape,
                                                        )
                                                )
                                            }
                                        }
                                    else if (listOutside)
                                        Box(Modifier.width(half).padding(end = paneGap)) {
                                            settingsList()
                                        }
                                    NavDisplay(
                                        backStack = stack,
                                        onBack = back,
                                        modifier =
                                            Modifier.weight(1f)
                                                .padding(
                                                    start =
                                                        if (wide && inSettings) paneGap else 0.dp
                                                )
                                                .then(
                                                    if (sessionList)
                                                        Modifier.listEdgeSwipe(listHidden) {
                                                            listHidden = !listHidden
                                                        }
                                                    else Modifier
                                                ),
                                        transitionSpec = { move(initialState, targetState, true) },
                                        popTransitionSpec = {
                                            move(initialState, targetState, false)
                                        },
                                        predictivePopTransitionSpec = {
                                            move(initialState, targetState, false)
                                        },
                                    ) { route ->
                                        NavEntry(route, route) {
                                            val base = latestFrame.value
                                            val routeFrame =
                                                Frame(
                                                    placeOfRoute(route, base.place),
                                                    base.listWidth,
                                                    base.sheet,
                                                    base.attention,
                                                    base.go,
                                                )
                                            val currentStack = latestStack.value
                                            val targetRoute = currentStack.last()
                                            val report =
                                                DisplayedEntry(
                                                    target = route == targetRoute,
                                                    blocking =
                                                        latestPop.value &&
                                                            route !in currentStack &&
                                                            !slides(route, targetRoute),
                                                )
                                            if (report.blocking) blockingRoutes.add(route)
                                            else blockingRoutes.remove(route)
                                            if (entries[route] != report) entries[route] = report
                                            val lifecycleOwner = LocalLifecycleOwner.current
                                            DisposableEffect(route) {
                                                val observer = LifecycleEventObserver { _, event ->
                                                    if (event == Lifecycle.Event.ON_DESTROY)
                                                        blockingRoutes.remove(route)
                                                }
                                                lifecycleOwner.lifecycle.addObserver(observer)
                                                onDispose {
                                                    lifecycleOwner.lifecycle.removeObserver(
                                                        observer
                                                    )
                                                    blockingRoutes.remove(route)
                                                    entries.remove(route)
                                                }
                                            }
                                            Box(
                                                Modifier.fillMaxSize()
                                                    .background(
                                                        MaterialTheme.colorScheme.surfaceDim
                                                    )
                                                    .then(
                                                        if (placed(route))
                                                            Modifier.padding(bottom = barHeight)
                                                                .consumeWindowInsets(
                                                                    PaddingValues(
                                                                        bottom = barHeight
                                                                    )
                                                                )
                                                        else Modifier
                                                    )
                                            ) {
                                                val current = machine
                                                val currentStarter = latestStarter.value
                                                val toggle = listToggle.takeIf { wide }
                                                val subjected = about
                                                val conversation =
                                                    if (route.startsWith("session/"))
                                                        remember(route) { opened }
                                                    else opened
                                                if (
                                                    route.startsWith("session/") &&
                                                        conversation != null
                                                )
                                                    DisposableEffect(route) {
                                                        sessionPages += conversation
                                                        onDispose { sessionPages -= conversation }
                                                    }
                                                val side: (@Composable () -> Unit)? =
                                                    if (beside) ({ pageOf(pages.last()) }) else null
                                                val replacement =
                                                    replacementSession(
                                                        route,
                                                        currentStack,
                                                        current?.entry?.id,
                                                        session,
                                                    )
                                                when {
                                                    replacement != null && current != null ->
                                                        OpeningSession(
                                                            current,
                                                            replacement,
                                                            !wide,
                                                            nextRequest,
                                                            toggle,
                                                        )
                                                    route == "home" ||
                                                        route.startsWith("archive/") ->
                                                        if (
                                                            wide &&
                                                                currentStarter != null &&
                                                                pending == null
                                                        )
                                                            StartPane(
                                                                currentStarter,
                                                                nextRequest,
                                                                toggle,
                                                            )
                                                        else if (wide)
                                                            HomeHint(
                                                                everyMachine.isEmpty(),
                                                                nextRequest.takeIf {
                                                                    session == null
                                                                },
                                                                toggle,
                                                            )
                                                        else home(routeFrame)
                                                    route.startsWith("page/") ->
                                                        pageOf(route.removePrefix("page/"))
                                                    route.startsWith(IN_SETTINGS) ->
                                                        pageOf(route.removePrefix(IN_SETTINGS))
                                                    route == "${Place.USAGE}" -> {
                                                        val sources =
                                                            remember(everyMachine) {
                                                                everyMachine.mapNotNull { m ->
                                                                    m.sessions?.let {
                                                                        UsageSource(
                                                                            m.entry.id,
                                                                            m.name,
                                                                            it,
                                                                        )
                                                                    }
                                                                }
                                                            }
                                                        if (side == null)
                                                            UsageScreen(
                                                                routeFrame,
                                                                usage,
                                                                sources,
                                                            )
                                                        else
                                                            Panes(
                                                                routeFrame.listWidth,
                                                                {
                                                                    UsageScreen(
                                                                        routeFrame,
                                                                        usage,
                                                                        sources,
                                                                    )
                                                                },
                                                                side,
                                                            )
                                                    }
                                                    route == "${Place.AUTOMATIONS}" ->
                                                        Panes(
                                                            routeFrame.listWidth,
                                                            {
                                                                TabPage(routeFrame) {
                                                                    Quiet(
                                                                        routeFrame.place.icon,
                                                                        "Coming soon",
                                                                        Modifier.fillMaxHeight(),
                                                                    )
                                                                }
                                                            },
                                                            side,
                                                        )
                                                    route == "${Place.BOTS}" ->
                                                        Panes(
                                                            routeFrame.listWidth,
                                                            {
                                                                TabPage(routeFrame) {
                                                                    Quiet(
                                                                        LineIcons.bot,
                                                                        "Coming soon",
                                                                        Modifier.fillMaxHeight(),
                                                                    )
                                                                }
                                                            },
                                                            side,
                                                        )
                                                    route == "${Place.FORGE}" ->
                                                        key(subjected?.sessions) {
                                                            ForgeScreen(
                                                                routeFrame,
                                                                all,
                                                                subjected,
                                                                forgeOverview,
                                                                {
                                                                    if (
                                                                        it.entry.id !=
                                                                            subjected?.entry?.id
                                                                    ) {
                                                                        subjected
                                                                            ?.sessions
                                                                            ?.forge
                                                                            ?.close()
                                                                        subject = it.entry.id
                                                                    }
                                                                },
                                                                back,
                                                                {
                                                                    place == Place.FORGE &&
                                                                        subjected != null &&
                                                                        shell.machines.value
                                                                            .orEmpty()
                                                                            .any {
                                                                                it.sessions ===
                                                                                    subjected
                                                                                        .sessions
                                                                            } &&
                                                                        about?.entry?.id ==
                                                                            subjected.entry.id
                                                                },
                                                                { subjected?.let { compose(it) } },
                                                                { id ->
                                                                    subjected?.let {
                                                                        openSession(it, id)
                                                                    }
                                                                },
                                                                side,
                                                            )
                                                        }
                                                    route == NOTIFICATION_SETUP -> {
                                                        if (watch?.setup?.shown == false)
                                                            SideEffect {
                                                                watch.updateSetup {
                                                                    copy(shown = true)
                                                                }
                                                            }
                                                        NotificationScreen(
                                                            checkNotNull(activity),
                                                            true,
                                                            null,
                                                            back,
                                                        )
                                                    }
                                                    current?.sessions == null ->
                                                        if (current != null && conversation != null)
                                                            ConversationPane(
                                                                current,
                                                                conversation,
                                                                back.takeIf { !wide },
                                                                nextRequest,
                                                                toggle,
                                                            ) {
                                                                over = "files"
                                                            }
                                                    else ->
                                                        key(current.sessions) {
                                                            when {
                                                                route == STARTING ->
                                                                    StartingPane(
                                                                        current,
                                                                        current.sessions,
                                                                        back,
                                                                    )
                                                                route == "files" ->
                                                                    if (opened != null)
                                                                        FilesRoute(
                                                                            current,
                                                                            current.sessions,
                                                                            opened,
                                                                            over == route &&
                                                                                place ==
                                                                                    Place.SESSIONS,
                                                                            back,
                                                                        )
                                                                conversation != null ->
                                                                    ConversationPane(
                                                                        current,
                                                                        conversation,
                                                                        back.takeIf { !wide },
                                                                        nextRequest,
                                                                        toggle,
                                                                    ) {
                                                                        over = "files"
                                                                    }
                                                            }
                                                        }
                                                }
                                            }
                                        }
                                    }
                                }
                                SubcomposeLayout(Modifier.matchParentSize()) { constraints ->
                                    val targetNow = latestStack.value.last()
                                    val blocker =
                                        entries.entries.lastOrNull { it.value.blocking }?.key
                                    val blockedTarget =
                                        blocker != null && blocker != targetNow && placed(targetNow)
                                    val top =
                                        if (blockedTarget) targetNow
                                        else displayedRoute(targetNow, entries, lastTop[0])
                                    lastTop[0] = top
                                    val hiddenUntil =
                                        if (blockedTarget && !placed(blocker)) blocker else null
                                    val bars =
                                        if (placed(top)) {
                                            subcompose("bar") {
                                                val base = latestFrame.value
                                                PlaceBar(
                                                    Frame(
                                                        placeOfRoute(top, base.place),
                                                        base.listWidth,
                                                        base.sheet,
                                                        base.attention,
                                                        base.go,
                                                    ),
                                                    Modifier.then(
                                                            if (hiddenUntil != null)
                                                                Modifier.drawWithContent {
                                                                    if (
                                                                        hiddenUntil !in
                                                                            blockingRoutes
                                                                    )
                                                                        drawContent()
                                                                }
                                                            else Modifier
                                                        )
                                                        .then(
                                                            if (top in cutRoots)
                                                                Modifier.opens(sheet)
                                                            else Modifier
                                                        )
                                                        .onSizeChanged {
                                                            barHeight =
                                                                with(density) {
                                                                    it.height.toDp()
                                                                }
                                                        },
                                                )
                                            }
                                        } else emptyList()
                                    layout(constraints.maxWidth, constraints.maxHeight) {
                                        val width = constraints.maxWidth
                                        val height = constraints.maxHeight
                                        for (measurable in bars) {
                                            val bar =
                                                measurable.measure(
                                                    Constraints(
                                                        maxWidth = width,
                                                        maxHeight = height,
                                                    )
                                                )
                                            bar.place((width - bar.width) / 2, height - bar.height)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            if (all != null) dialogs.Show(shell, all)
            all?.find { it.entry.id == identified }?.let { IdentitySheet(it) { identified = null } }
            PromptDialogs(shell.prompts)
        }
    }
}

private fun Modifier.listEdgeSwipe(hidden: Boolean, toggle: () -> Unit) =
    pointerInput(hidden) {
        val edge = if (hidden) 48.dp.toPx() else 16.dp.toPx()
        val threshold = 48.dp.toPx()
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (down.position.x > edge) return@awaitEachGesture
            val direction = if (hidden) 1 else -1
            val drag =
                awaitHorizontalTouchSlopOrCancellation(down.id) { change, _ ->
                    change.consume()
                } ?: return@awaitEachGesture
            var distance = drag.position.x - down.position.x
            val finished =
                horizontalDrag(drag.id) {
                    distance += it.positionChange().x
                    it.consume()
                }
            if (finished && distance * direction > threshold) toggle()
        }
    }

@Composable
private fun StartPane(starter: Starter, next: HeaderAction?, toggle: (@Composable () -> Unit)?) {
    Page("New session", null, actions = listOfNotNull(next), leading = toggle) {
        BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            starter.open(maxHeight)
        }
    }
}

@Composable
private fun HomeHint(empty: Boolean, next: HeaderAction?, toggle: (@Composable () -> Unit)?) {
    Page(null, null, leading = toggle) {
        Column(
            Modifier.fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 12.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Quiet(
                LineIcons.messagesSquare,
                if (empty) "Your sessions appear here once a connection works."
                else "Choose a session to read it here.",
            )
            if (next != null) key(next.key) { next.button(CircleShape) }
        }
    }
}

@Composable
private fun SettingsPage(
    page: String,
    shell: Shell,
    machines: List<Machine>,
    machine: Machine?,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    leave: () -> Unit,
    choose: @Composable () -> Unit,
    pick: (String) -> Unit,
    connect: (MachineEntry) -> Unit,
    identify: (String) -> Unit,
    open: (String) -> Unit,
    show: (String) -> Unit,
    edited: () -> Unit,
    connections: @Composable (back: (() -> Unit)?) -> Unit,
    notifications: @Composable () -> Unit,
) {
    when (page) {
        "notifications" -> notifications()
        "connections" -> connections(back)
        "key" -> PhoneKeyScreen(shell.keys, back)
        "appearance" -> AppearancePage(back)
        "new-sessions" -> NewSessionsPage(machine, machines, pick, back)
        "worktrees" -> WorktreesPage(machine, machines, pick, back)
        "mcp" -> McpPage(machine, machines, pick, back)
        "about" -> AboutPage(machines, back, open)
        NOTES -> WhatsNewPage(leave)
        REPORT -> ReportPage(machines, leave)
        LICENCES -> LicencesPage(leave, open)
        "lock" -> AppLockScreen(back)
        "dictation" -> DictationPage(machines, back)
        "add",
        "scan" ->
            MachineForm(
                shell,
                machines,
                null,
                back,
                { show(it.id) },
                scan = page == "scan",
                onEdited = edited,
            )
        else ->
            if (page.startsWith(LICENCE)) LicencePage(page.removePrefix(LICENCE), leave)
            else if (machine != null)
                key(machine.entry.id) {
                    when (page) {
                        "connection" ->
                            ConnectionPage(
                                machine,
                                dialogs,
                                back,
                                { connect(machine.entry) },
                                { identify(machine.entry.id) },
                                open,
                            )
                        "edit" ->
                            MachineForm(
                                shell,
                                machines,
                                machine,
                                back,
                                { show(it.id) },
                                onEdited = edited,
                            )
                        "server" -> ServerScreen(machine, dialogs, back)
                        "help" -> ConnectionHelpPage(machine, back) { connect(machine.entry) }
                        "projects" -> ProjectsScreen(machine, back, leave, choose)
                        "agents" -> AgentsScreen(machine, back, choose)
                    }
                }
    }
}

/** The connection a new session starts on until the person chooses another. */
@Composable
private fun startingMachine(machines: List<Machine>, only: String?, selected: String?): Machine? {
    val able = machines.mapNotNull { machine ->
        val directory = key(machine.entry.id) { machine.directory() }
        (machine to directory).takeIf {
            directory.entities.values.any { it.data is EntityData.Project }
        }
    }
    fun find(id: String?) = able.find { it.first.entry.id == id }
    val chosen = able.find { (machine) ->
        key(machine.entry.id) { machine.project.collectAsState().value } != null
    }
    return (chosen
            ?: find(only)
            ?: find(selected)
            ?: able.maxByOrNull { (_, directory) ->
                directory.entities.values.maxOfOrNull {
                    (it.data as? EntityData.Session)?.lastActivity ?: 0
                } ?: 0
            })
        ?.first
}

@Composable
internal fun NotificationPermission(activity: MainActivity) {
    val watch = activity.watch
    val request =
        rememberLauncherForActivityResult(remember { RequestPermission() }) {
            activity.refreshNotifications()
        }
    val explain by watch.explain.collectAsState()
    if (!explain) return
    CoverConversation()
    val dismiss = { watch.explain.value = false }
    AlertDialog(
        onDismissRequest = dismiss,
        text = {
            Text(
                "Whaleshark can tell you when a session needs you or finishes, while the app is closed. Allow notifications?"
            )
        },
        confirmButton = {
            Action("Continue", "allow-notifications", look = Look.FILLED) {
                dismiss()
                watch.requested()
                request.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        },
        dismissButton = { Action("Not now", "skip-notifications", onClick = dismiss) },
    )
}
