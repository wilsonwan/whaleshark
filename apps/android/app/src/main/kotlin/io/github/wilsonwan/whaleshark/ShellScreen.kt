package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.ui.NavDisplay
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MachineIcon

@Composable
internal fun Action(text: String, tag: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).testTag(tag),
    ) {
        Text(text)
    }
}

@Composable
internal fun Header(
    title: String,
    back: (() -> Unit)? = null,
    menu: Map<String, () -> Unit> = emptyMap(),
    icon: MachineIcon? = null,
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) Action("Back", "back", onClick = back)
        if (icon != null)
            ProvideTextStyle(MaterialTheme.typography.titleLarge) {
                ConnectionIcon(icon, Modifier.padding(start = 8.dp))
            }
        Text(
            title,
            Modifier.weight(1f).padding(horizontal = 8.dp),
            style = MaterialTheme.typography.titleLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (menu.isNotEmpty()) {
            var open by rememberSaveable { mutableStateOf(false) }
            Box {
                Action("Menu", "menu-$title") { open = true }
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
        confirmButton = { Action(label, "confirm", onClick = confirm) },
        dismissButton = { Action("Cancel", "cancel", onClick = dismiss) },
    )
}

@Composable
internal fun ShellScreen(shell: Shell) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle.currentStateFlow
    val activity = LocalActivity.current as? MainActivity
    val window = LocalWindowInfo.current
    val machines by shell.machines.collectAsState()
    val message by shell.message.collectAsState()
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var session by rememberSaveable { mutableStateOf<String?>(null) }
    var over by rememberSaveable { mutableStateOf<String?>(null) }
    var refusal by rememberSaveable { mutableStateOf<Refusal?>(null) }
    var management by rememberSaveable { mutableStateOf<String?>(null) }
    val watch = activity?.watch
    val opening = watch?.opening?.collectAsState()?.value
    var pending by rememberSaveable { mutableStateOf<String?>(null) }
    val foreground by lifecycle.collectAsState()
    val currentMachine = machines?.find { it.entry.id == selected }
    val source = currentMachine?.sessions
    val uncovered =
        window.isWindowFocused &&
            foreground == Lifecycle.State.RESUMED &&
            activity?.covers == 0 &&
            source?.page == null &&
            over == null &&
            management == null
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
                    over == null &&
                    management == null
            }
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
            management = null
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
    val open: (MachineEntry) -> Unit = {
        pending = null
        management = null
        selected = it.id
        session = null
        over = null
    }
    val addState by shell.addState.collectAsState()
    LaunchedEffect(addState) {
        val saved = addState as? AddState.Saved ?: return@LaunchedEffect
        if (shell.addState.compareAndSet(saved, AddState.Idle)) {
            open(saved.entry)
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
    val archives = machines?.find { it.entry.id == selected }?.sessions?.archives
    val back: () -> Unit = {
        pending = null
        when {
            management != null -> {
                val projects = machines?.find { it.entry.id == selected }?.sessions?.projects
                val handled =
                    when (management) {
                        "projects" -> projects?.back()
                        "forge" -> source?.forge?.back()
                        else -> false
                    }
                if (handled != true) management = null
            }
            over != null -> over = null
            session != null -> session = null
            archives?.showing == true -> archives.close()
            else -> selected = null
        }
    }
    val dialogs = retain { ServerDialogs() }
    var identified by rememberSaveable { mutableStateOf<String?>(null) }
    val all = machines
    Surface(Modifier.fillMaxSize()) {
        if (all != null)
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val wide by rememberUpdatedState(maxWidth >= 600.dp)
                val machine by rememberUpdatedState(all.find { it.entry.id == selected })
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
                val panel = machine?.server
                val inline =
                    key(panel) { machine?.state() }.needsServerCard() &&
                        management == null &&
                        (opened == null || wide) &&
                        (over == null || (over == "new" && wide))
                if (panel != null && (over == "server" || inline)) {
                    RetainedEffect(panel) {
                        panel.send(ServerCommand.OPEN, panel.current())
                        onRetire {}
                    }
                }
                LaunchedEffect(panel, over) {
                    if (over == "server" && panel == null) over = null
                }
                val listState = key(selected) { rememberLazyListState() }
                val stack =
                    listOfNotNull(
                        "machines",
                        machine?.entry?.id?.let { "machine/$it" },
                        opened?.let { "session/$it" },
                        over,
                        management,
                    )
                val list: @Composable () -> Unit = {
                    MachinesList(
                        machines.orEmpty(),
                        selected,
                        open,
                        connect,
                        { identified = it.id },
                        {
                            open(it)
                            over = "settings"
                        },
                        { over = "add" },
                        { over = "key" },
                        dialogs,
                        checkNotNull(activity),
                    ) { event ->
                        refusal = event
                        over = "notifications"
                    }
                }
                Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                    source?.watching?.let { if (!it.menu) WatchFailure(it) }
                    message?.let { text ->
                        Row(
                            Modifier.padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(text, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                            Action("Dismiss", "dismiss") { shell.message.value = null }
                        }
                    }
                    NavDisplay(backStack = stack, onBack = back, modifier = Modifier.weight(1f)) {
                        route ->
                        NavEntry(route) {
                            val current = machine
                            when (route) {
                                "machines" -> list()
                                "forge" ->
                                    if (current != null && management == "forge")
                                        ForgeScreen(
                                            current,
                                            wide,
                                            back,
                                            {
                                                management == "forge" &&
                                                    shell.machines.value.orEmpty().any {
                                                        it.sessions === current.sessions
                                                    } &&
                                                    selected == current.entry.id
                                            },
                                            {
                                                management = null
                                                over = "new"
                                            },
                                            {
                                                management = null
                                                openSession(current, it)
                                            },
                                        )
                                "projects" -> current?.let { ProjectsScreen(it, back) }
                                "agents" -> current?.let { AgentsScreen(it, back) }
                                "server" -> current?.let { ServerScreen(it, dialogs, back) }
                                "notifications",
                                "notification-setup" -> {
                                    val initial = route == "notification-setup"
                                    if (initial && watch?.setup?.shown == false)
                                        SideEffect { watch.updateSetup { copy(shown = true) } }
                                    NotificationScreen(
                                        checkNotNull(activity),
                                        initial,
                                        refusal,
                                        back,
                                    )
                                }
                                "key" -> PhoneKeyScreen(shell.keys, back)
                                "add",
                                "settings" -> {
                                    val old = if (route == "settings") current else null
                                    if (route == "add" || old != null)
                                        MachineForm(
                                            shell,
                                            machines.orEmpty(),
                                            old,
                                            back,
                                            open,
                                            onEdited = { removed ->
                                                over = null
                                                if (removed) {
                                                    selected = null
                                                    session = null
                                                }
                                            },
                                        )
                                }
                                else ->
                                    if (current != null)
                                        key(current.sessions) {
                                            val id =
                                                if (route == "files") opened
                                                else if (route.startsWith("session/"))
                                                    route.removePrefix("session/")
                                                else null
                                            val creating = route == "new"
                                            val create = {
                                                current.sessions
                                                    ?.newSession
                                                    ?.open(current.project.value)
                                                over = "new"
                                            }
                                            val sessionsList: @Composable () -> Unit = {
                                                MachinePane(
                                                    current,
                                                    if (id == null && !creating) back else null,
                                                    { connect(current.entry) },
                                                    { identified = current.entry.id },
                                                    { over = "settings" },
                                                    listState,
                                                    id,
                                                    if (creating) null else create,
                                                    dialogs,
                                                    { over = "server" },
                                                    { management = "projects" },
                                                    { management = "agents" },
                                                    { management = "forge" },
                                                ) {
                                                    openSession(current, it)
                                                }
                                            }
                                            if (creating && current.sessions != null)
                                                Panes(wide, sessionsList) {
                                                    NewSessionPane(current, current.sessions, back)
                                                }
                                            else if (id == null) Panes(wide, list, sessionsList)
                                            else
                                                Panes(wide, sessionsList) {
                                                    if (
                                                        route == "files" && current.sessions != null
                                                    )
                                                        FilesRoute(
                                                            current,
                                                            current.sessions,
                                                            id,
                                                            over == route && management == null,
                                                            back,
                                                        )
                                                    else
                                                        ConversationPane(current, id, back) {
                                                            over = "files"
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
internal fun Panes(wide: Boolean, list: @Composable () -> Unit, detail: @Composable () -> Unit) {
    Row(Modifier.fillMaxSize()) {
        if (wide) {
            Box(Modifier.weight(0.42f)) { list() }
            VerticalDivider()
        }
        Box(Modifier.weight(0.58f)) { detail() }
    }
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
            Action("Continue", "allow-notifications") {
                dismiss()
                watch.requested()
                request.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        },
        dismissButton = { Action("Not now", "skip-notifications", onClick = dismiss) },
    )
}
