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
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) Action("Back", "back", onClick = back)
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
    var management by rememberSaveable { mutableStateOf<String?>(null) }
    val permission =
        rememberLauncherForActivityResult(RequestPermission()) { granted ->
            if (!granted) shell.message.value = LAN_REFUSED
            shell.pendingPermission?.let(shell::connect)
            shell.pendingPermission = null
        }
    val connect: (MachineEntry) -> Unit = { entry ->
        if (Build.VERSION.SDK_INT >= 37 && shell.needsPermission(entry)) {
            shell.pendingPermission = entry.id
            permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
        } else shell.connect(entry.id)
    }
    val open: (MachineEntry) -> Unit = {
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
    val archives = machines?.find { it.entry.id == selected }?.sessions?.archives
    val back: () -> Unit = {
        when {
            management != null -> {
                val projects = machines?.find { it.entry.id == selected }?.sessions?.projects
                if (management != "projects" || projects?.back() != true) management = null
            }
            over != null -> over = null
            session != null -> session = null
            archives?.showing == true -> archives.close()
            else -> selected = null
        }
    }
    val dialogs = retain { ServerDialogs() }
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
                        { over = "add" },
                        { over = "key" },
                        dialogs,
                    )
                }
                Column(Modifier.fillMaxSize().safeDrawingPadding()) {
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
                                "projects" -> current?.let { ProjectsScreen(it, back) }
                                "agents" -> current?.let { AgentsScreen(it, back) }
                                "server" -> current?.let { ServerScreen(it, dialogs, back) }
                                "key" -> PhoneKeyScreen(shell.keys, back)
                                "add",
                                "settings" -> {
                                    val old = if (route == "settings") current?.entry else null
                                    if (route == "add" || old != null)
                                        MachineForm(
                                            shell,
                                            machines.orEmpty().map { it.entry },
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
                                                    { over = "settings" },
                                                    listState,
                                                    id,
                                                    if (creating) null else create,
                                                    dialogs,
                                                    { over = "server" },
                                                    { management = "projects" },
                                                    { management = "agents" },
                                                ) {
                                                    over = null
                                                    session = it
                                                    current.sessions?.let { source ->
                                                        source.selected.value = it
                                                        source.reads.open(it) {
                                                            source.page?.store?.session != it &&
                                                                window.isWindowFocused &&
                                                                lifecycle.value ==
                                                                    Lifecycle.State.RESUMED &&
                                                                activity?.covers == 0 &&
                                                                machine?.sessions === source &&
                                                                session == it &&
                                                                over == null &&
                                                                management == null
                                                        }
                                                    }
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
        PromptDialogs(shell.prompts)
    }
}

@Composable
private fun Panes(wide: Boolean, list: @Composable () -> Unit, detail: @Composable () -> Unit) {
    Row(Modifier.fillMaxSize()) {
        if (wide) {
            Box(Modifier.weight(0.42f)) { list() }
            VerticalDivider()
        }
        Box(Modifier.weight(0.58f)) { detail() }
    }
}
