package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun Header(
    title: String,
    back: (() -> Unit)? = null,
    menu: Map<String, () -> Unit> = emptyMap(),
    icon: MachineIcon? = null,
    detail: (@Composable () -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) IconAction(LineIcons.arrowLeft, "Back", "back", onClick = back)
        if (icon != null)
            ProvideTextStyle(MaterialTheme.typography.titleLarge) {
                ConnectionIcon(icon, Modifier.padding(start = 8.dp))
            }
        Column(Modifier.weight(1f).padding(horizontal = 8.dp)) {
            Text(
                title,
                style =
                    if (detail == null) MaterialTheme.typography.titleLarge
                    else MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            detail?.invoke()
        }
        trailing()
        if (menu.isNotEmpty()) {
            var open by rememberSaveable { mutableStateOf(false) }
            Box {
                IconAction(LineIcons.ellipsisVertical, "Menu", "menu-$title") { open = true }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    CoverConversation()
                    for ((label, action) in menu) DropdownMenuItem(
                        text = { Text(label) },
                        onClick = {
                            open = false
                            action()
                        },
                        modifier = Modifier.heightIn(min = 48.dp).testTag("menu-$label"),
                    )
                }
            }
        }
    }
}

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

private fun slide(forward: Boolean): ContentTransform {
    fun offset(width: Int) = width / 10 * if (forward) 1 else -1
    return (fadeIn(tween(180)) + slideInHorizontally(tween(220)) { offset(it) }) togetherWith
        (fadeOut(tween(120)) + slideOutHorizontally(tween(220)) { -offset(it) })
}

private val still = EnterTransition.None togetherWith ExitTransition.None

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
    var fromHome by rememberSaveable { mutableStateOf(false) }
    var subject by rememberSaveable { mutableStateOf<String?>(null) }
    var only by rememberSaveable { mutableStateOf<String?>(null) }
    var waiting by rememberSaveable { mutableStateOf(false) }
    var refusal by rememberSaveable { mutableStateOf<Refusal?>(null) }
    val homeView = rememberHomeView()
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
    fun bare() = over == null && place == Place.SESSIONS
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
        fromHome = false
        if (next == place && next == Place.SETTINGS) pages = emptyList()
        if (next == place && next == Place.SESSIONS) homeView.listState.requestScrollToItem(0)
        place = next
    }
    fun settings(page: String, connection: String? = null) {
        pending = null
        if (connection != null) subject = connection
        if (place == Place.SESSIONS) fromHome = true
        place = Place.SETTINGS
        pages = listOf(page)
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
        if (ready) SideEffect { over = "notification-setup" }
    }
    val archived = machines?.find { it.sessions?.archives?.showing == true }
    val page = if (place == Place.SETTINGS) pages.lastOrNull() else null
    val back: () -> Unit = {
        pending = null
        when (place) {
            Place.FORGE ->
                if (subjectMachine?.sessions?.forge?.back() != true) place = Place.SESSIONS
            Place.SETTINGS ->
                when {
                    page == null -> place = Place.SESSIONS
                    page == "projects" && subjectMachine?.sessions?.projects?.back() == true -> Unit
                    else -> {
                        pages = pages.dropLast(1)
                        if (pages.isEmpty() && fromHome) place = Place.SESSIONS
                    }
                }
            Place.SESSIONS ->
                when {
                    over != null -> over = null
                    session != null -> session = null
                    else -> archived?.sessions?.archives?.close()
                }
        }
    }
    val dialogs = retain { ServerDialogs() }
    var identified by rememberSaveable { mutableStateOf<String?>(null) }
    val all = machines
    Surface(Modifier.fillMaxSize()) {
        if (all != null)
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val wide by rememberUpdatedState(maxWidth >= NARROW_WINDOW.dp)
                val machine by rememberUpdatedState(all.find { it.entry.id == selected })
                val about by rememberUpdatedState(subjectMachine)
                val sessions = machine?.sessions
                val opened = if (machine != null) session else null
                if (sessions != null && opened != null) {
                    RetainedEffect(sessions, opened) {
                        sessions.selected.value = opened
                        onRetire { sessions.selected.compareAndSet(opened, null) }
                    }
                }
                val destination = sessions?.newSession?.destination
                LaunchedEffect(sessions, destination, over) {
                    if (over != null) sessions?.closePage()
                    if (over == "new" && destination != null && machine?.sessions === sessions) {
                        session = destination
                        over = null
                    }
                }
                val panel = about?.server
                val probes =
                    page == "server" ||
                        page == "connection" && key(panel) { about?.state() }.needsServerCard()
                if (panel != null && probes) {
                    RetainedEffect(panel) {
                        panel.send(ServerCommand.OPEN, panel.current())
                        onRetire {}
                    }
                }
                LaunchedEffect(panel, page) {
                    if (page == "server" && panel == null) pages = pages.dropLast(1)
                }
                fun create(machine: Machine) {
                    if (selected != machine.entry.id) session = null
                    selected = machine.entry.id
                    machine.sessions?.newSession?.open(machine.project.value)
                    place = Place.SESSIONS
                    over = "new"
                }
                val bar: @Composable () -> Unit = {
                    val starting = startingMachine(all, only, selected)
                    PlaceBar(
                        place,
                        ::go,
                        starting?.takeIf { over != "new" }?.let { { create(it) } },
                    )
                }
                val home: @Composable () -> Unit = {
                    val showing = archived
                    if (all.isEmpty()) StartScreen({ settings("add") }, { settings("scan") })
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
                                        Modifier.padding(horizontal = 16.dp),
                                    ) { id ->
                                        showing.sessions.archives.close()
                                        all.find { it.entry.id == id }?.sessions?.archives?.open()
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
                                waiting,
                            )
                        fun find(id: String) = all.find { it.entry.id == id }
                        HomePane(
                            all.map { key(it.entry.id) { it.source() } },
                            filter,
                            homeView,
                            opened?.let { "$selected/$it" },
                            HomeActions(
                                open = { id, session ->
                                    find(id)?.let { openSession(it, session) }
                                },
                                filter = { next ->
                                    only = next.connection
                                    waiting = next.waiting
                                    for (choice in all) choice.project.value =
                                        next.project
                                            ?.takeIf { it.connection == choice.entry.id }
                                            ?.project
                                },
                                archives = { find(it)?.sessions?.archives?.open() },
                                fix = { id, trouble ->
                                    if (trouble.connects) find(id)?.let { connect(it.entry) }
                                    else settings("connection", id)
                                },
                                connections = {
                                    pages = emptyList()
                                    place = Place.SETTINGS
                                },
                                addProject = { settings("projects", it) },
                            ),
                            opening = pending != null,
                            notice = {
                                if (activity != null)
                                    NotificationLine(activity) { event ->
                                        refusal = event
                                        settings("notifications")
                                    }
                            },
                        )
                    }
                }
                val settingsList: @Composable () -> Unit = {
                    SettingsScreen(all, page, about?.entry?.id, dialogs, connect) { next, id ->
                        refusal = null
                        fromHome = false
                        settings(next, id)
                    }
                }
                val stack =
                    listOfNotNull(
                        "home",
                        archived?.let { "archive/${it.entry.id}" },
                        opened?.let { "session/$selected/$it" },
                        over,
                    ) +
                        when (place) {
                            Place.SESSIONS -> emptyList()
                            Place.FORGE -> listOf("forge")
                            Place.SETTINGS -> listOf("settings") + pages.map { "settings/$it" }
                        }
                val roots = setOf("home", "forge", "settings")
                fun move(from: Scene<String>, to: Scene<String>, forward: Boolean) =
                    if (
                        wide ||
                            from.entries.last().contentKey in roots &&
                                to.entries.last().contentKey in roots
                    )
                        still
                    else slide(forward)
                @Composable
                fun Half(content: @Composable () -> Unit) {
                    Column(Modifier.fillMaxSize()) {
                        Box(Modifier.weight(1f)) { content() }
                        if (wide || WindowInsets.ime.getBottom(LocalDensity.current) == 0) bar()
                    }
                }
                Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                    for (choice in all) choice.sessions?.watching?.let {
                        if (!it.menu) WatchFailure(it)
                    }
                    message?.let { text ->
                        Row(
                            Modifier.padding(start = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(text, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                            IconAction(LineIcons.x, "Dismiss", "dismiss") {
                                shell.message.value = null
                            }
                        }
                    }
                    Row(Modifier.weight(1f)) {
                        if (wide && place != Place.FORGE) {
                            Box(Modifier.weight(1f)) {
                                Half(if (place == Place.SETTINGS) settingsList else home)
                            }
                            VerticalDivider()
                        }
                        NavDisplay(
                            backStack = stack,
                            onBack = back,
                            modifier = Modifier.weight(1f),
                            transitionSpec = { move(initialState, targetState, true) },
                            popTransitionSpec = { move(initialState, targetState, false) },
                            predictivePopTransitionSpec = {
                                move(initialState, targetState, false)
                            },
                        ) { route ->
                            NavEntry(route) {
                                val current = machine
                                val subjected = about
                                val choose: @Composable () -> Unit = {
                                    if (subjected != null)
                                        ConnectionChip(
                                            all,
                                            subjected,
                                            Modifier.padding(horizontal = 16.dp),
                                        ) {
                                            subject = it
                                        }
                                }
                                when {
                                    route == "home" || route.startsWith("archive/") ->
                                        if (wide) HomeHint(all.isEmpty()) else Half(home)
                                    route == "settings" ->
                                        if (wide)
                                            Quiet(
                                                LineIcons.settings,
                                                "Choose a setting.",
                                                Modifier.fillMaxHeight(),
                                            )
                                        else Half(settingsList)
                                    route == "forge" ->
                                        if (subjected == null)
                                            Panes(
                                                wide,
                                                {
                                                    Half {
                                                        Quiet(
                                                            LineIcons.gitPullRequest,
                                                            "Add a connection to see pull requests, issues and runs.",
                                                            Modifier.fillMaxHeight(),
                                                        )
                                                    }
                                                },
                                                null,
                                            )
                                        else
                                            key(subjected.sessions) {
                                                ForgeScreen(
                                                    subjected,
                                                    wide,
                                                    back,
                                                    {
                                                        place == Place.FORGE &&
                                                            shell.machines.value.orEmpty().any {
                                                                it.sessions === subjected.sessions
                                                            } &&
                                                            about?.entry?.id == subjected.entry.id
                                                    },
                                                    {
                                                        if (selected != subjected.entry.id)
                                                            session = null
                                                        selected = subjected.entry.id
                                                        place = Place.SESSIONS
                                                        over = "new"
                                                    },
                                                    { openSession(subjected, it) },
                                                    choose,
                                                    bar,
                                                )
                                            }
                                    route == "notification-setup" -> {
                                        if (watch?.setup?.shown == false)
                                            SideEffect { watch.updateSetup { copy(shown = true) } }
                                        NotificationScreen(checkNotNull(activity), true, null, back)
                                    }
                                    route.startsWith("settings/") ->
                                        SettingsPage(
                                            route.removePrefix("settings/"),
                                            shell,
                                            all,
                                            subjected,
                                            dialogs,
                                            back.takeIf { !wide || pages.size > 1 },
                                            back,
                                            choose,
                                            connect,
                                            { identified = it },
                                            { pages = pages + it },
                                            { settings("connection", it) },
                                            { removed ->
                                                pages =
                                                    if (removed) emptyList() else pages.dropLast(1)
                                                if (removed && selected == about?.entry?.id) {
                                                    selected = null
                                                    session = null
                                                }
                                            },
                                            {
                                                NotificationScreen(
                                                    checkNotNull(activity),
                                                    false,
                                                    refusal,
                                                    back.takeIf { !wide },
                                                )
                                            },
                                        )
                                    current?.sessions == null ->
                                        if (current != null && opened != null)
                                            ConversationPane(
                                                current,
                                                opened,
                                                back.takeIf { !wide },
                                            ) {
                                                over = "files"
                                            }
                                    else ->
                                        key(current.sessions) {
                                            when {
                                                route == "new" ->
                                                    NewSessionPane(
                                                        current,
                                                        current.sessions,
                                                        all.filter { it.sessions != null },
                                                        { other ->
                                                            val from = current.sessions.newSession
                                                            create(other)
                                                            other.sessions
                                                                ?.newSession
                                                                ?.exchangeText(from, current.name)
                                                        },
                                                        back,
                                                    )
                                                route == "files" ->
                                                    if (opened != null)
                                                        FilesRoute(
                                                            current,
                                                            current.sessions,
                                                            opened,
                                                            over == route &&
                                                                place == Place.SESSIONS,
                                                            back,
                                                        )
                                                opened != null ->
                                                    ConversationPane(
                                                        current,
                                                        opened,
                                                        back.takeIf { !wide },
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
            }
        if (all != null) dialogs.Show(shell, all)
        all?.find { it.entry.id == identified }?.let { IdentitySheet(it) { identified = null } }
        PromptDialogs(shell.prompts)
    }
}

@Composable
private fun HomeHint(empty: Boolean) {
    Quiet(
        LineIcons.messagesSquare,
        if (empty) "Your sessions appear here once a connection works."
        else "Choose a session to read it here.",
        Modifier.fillMaxHeight(),
    )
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
    connect: (MachineEntry) -> Unit,
    identify: (String) -> Unit,
    open: (String) -> Unit,
    show: (String) -> Unit,
    edited: (removed: Boolean) -> Unit,
    notifications: @Composable () -> Unit,
) {
    when (page) {
        "notifications" -> notifications()
        "key" -> PhoneKeyScreen(shell.keys, back)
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
            if (machine != null)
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
