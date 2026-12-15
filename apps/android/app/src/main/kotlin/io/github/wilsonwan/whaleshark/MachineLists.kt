package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
private fun clock(period: Long, now: () -> Long = System::currentTimeMillis): Long {
    val time by
        produceState(now(), period) {
            while (true) {
                value = now()
                delay(period)
            }
        }
    return time
}

@Composable internal fun Machine.state() = sessions?.link?.state?.collectAsState()?.value

@Composable
internal fun ConnectionStatus(state: MachineState?, stale: Boolean = false) {
    val status =
        state?.status(if (state is MachineState.Reconnecting) clock(1000) else 0)
            ?: Status("Needs you · local network permission", ColorTokens.statusApprBadgeFg)
    val words = status.words
    Text(
        if (stale) "Not up to date · $words" else words,
        color = LocalWhalesharkColors.current[status.color],
        style = MaterialTheme.typography.bodyMedium,
    )
    for (change in state?.warnings().orEmpty()) {
        Text(
            "Host key changed for ${change.address}\nStored: ${change.stored}\nOffered: ${change.offered}",
            color = MaterialTheme.colorScheme.error,
        )
    }
}

@Composable
internal fun MachinesList(
    machines: List<Machine>,
    selected: String?,
    open: (MachineEntry) -> Unit,
    connect: (MachineEntry) -> Unit,
    identify: (MachineEntry) -> Unit,
    configure: (MachineEntry) -> Unit,
    add: () -> Unit,
    key: () -> Unit,
    dialogs: ServerDialogs,
    activity: MainActivity,
    notifications: (Refusal?) -> Unit,
) {
    Column(Modifier.fillMaxSize().testTag("machines")) {
        Header(
            "Connections",
            menu =
                mapOf(
                    "Phone key" to key,
                    "Notifications" to { notifications(null) },
                ),
        )
        if (machines.isEmpty()) {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                NotificationCards(activity, notifications)
                Text("No connections yet. Add one to start.")
                Action("Add a connection", "add", onClick = add)
            }
        } else
            Box(Modifier.fillMaxSize()) {
                LazyColumn(contentPadding = PaddingValues(bottom = 92.dp)) {
                    item { NotificationCards(activity, notifications) }
                    items(machines, key = { it.entry.id }) { machine ->
                        val entry = machine.entry
                        val state = machine.state()
                        var menu by rememberSaveable(entry.id) { mutableStateOf(false) }
                        Surface(
                            color =
                                if (selected == entry.id)
                                    MaterialTheme.colorScheme.secondaryContainer
                                else MaterialTheme.colorScheme.surface
                        ) {
                            Row {
                                Column(
                                    Modifier.weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("open-${entry.id}")
                                        .combinedClickable(
                                            onLongClickLabel = "More actions",
                                            onLongClick = { menu = true },
                                            onClick = { open(entry) },
                                        )
                                        .padding(16.dp)
                                ) {
                                    ProvideTextStyle(MaterialTheme.typography.titleMedium) {
                                        Row(
                                            Modifier,
                                            Arrangement.spacedBy(8.dp),
                                            Alignment.CenterVertically,
                                        ) {
                                            ConnectionIcon(machine.icon)
                                            Text(
                                                machine.name,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                    Text(
                                        entry.addresses.first().toString(),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    ConnectionStatus(state)
                                    if (machine.server != null)
                                        ServerRow(machine, state, machine.server, dialogs)
                                    if (state == null || state is MachineState.NeedsPerson)
                                        Action("Connect", "connect-${entry.id}") { connect(entry) }
                                }
                                MachineMenu(machine, menu, { menu = it }, { identify(entry) }) {
                                    configure(entry)
                                }
                            }
                        }
                        HorizontalDivider()
                    }
                }
                FloatingActionButton(
                    onClick = add,
                    modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp).testTag("add"),
                ) {
                    Text("Add a connection", Modifier.padding(horizontal = 18.dp))
                }
            }
    }
}

@Composable
private fun MachineMenu(
    machine: Machine,
    open: Boolean,
    show: (Boolean) -> Unit,
    identify: () -> Unit,
    configure: () -> Unit,
) {
    val id = machine.entry.id
    Box(Modifier.padding(top = 8.dp)) {
        IconButton(
            onClick = { show(true) },
            modifier =
                Modifier.size(48.dp).testTag("more-$id").semantics {
                    contentDescription = "More actions for ${machine.name}"
                },
        ) {
            Icon(LineIcons.ellipsisVertical, contentDescription = null, Modifier.size(20.dp))
        }
        DropdownMenu(open, onDismissRequest = { show(false) }) {
            CoverConversation()
            for ((label, tag, action) in
                listOf(
                    Triple("Name and icon…", "identify-$id", identify),
                    Triple("Connection settings", "configure-$id", configure),
                )) DropdownMenuItem(
                text = { Text(label) },
                onClick = {
                    show(false)
                    action()
                },
                modifier = Modifier.heightIn(min = 48.dp).testTag(tag),
            )
        }
    }
}

private val emptyDirectory = DirectorySnapshot(null, emptyMap())

@Composable
internal fun Machine.directory() =
    sessions?.link?.directory?.snapshot?.collectAsState()?.value ?: emptyDirectory

@Composable
internal fun MachinePane(
    machine: Machine,
    back: (() -> Unit)?,
    connect: () -> Unit,
    identify: () -> Unit,
    settings: () -> Unit,
    listState: LazyListState,
    selected: String?,
    newSession: (() -> Unit)?,
    dialogs: ServerDialogs,
    server: () -> Unit,
    projects: () -> Unit,
    showAgents: () -> Unit,
    forge: () -> Unit,
    open: (String) -> Unit,
) {
    val project by machine.project.collectAsState()
    val state = machine.state()
    val sessions = machine.sessions
    if (sessions != null && sessions.archives.showing) {
        ArchivePane(sessions, machine.directory(), machine.name, selected, open)
        return
    }
    val panel = machine.server
    SessionPane(
        machine.name,
        state,
        machine.directory(),
        back,
        connect,
        settings,
        listState,
        selected,
        open,
        project,
        { machine.project.value = it },
        machine.sessions?.agents,
        newSession,
        machine = machine.sessions,
        identify = identify,
        icon = machine.icon,
        projects = projects,
        showAgents = showAgents,
        forge = forge.takeIf { sessions != null },
        server = server.takeIf { panel != null && !state.needsServerCard() },
        card = {
            if (panel != null && state.needsServerCard()) ServerCard(machine, panel, dialogs)
        },
    )
}

@Composable
internal fun SessionPane(
    name: String,
    state: MachineState?,
    directory: DirectorySnapshot,
    back: (() -> Unit)?,
    connect: () -> Unit,
    settings: () -> Unit,
    listState: LazyListState,
    selected: String?,
    open: (String) -> Unit,
    project: String?,
    filter: (String?) -> Unit,
    agents: AgentList? = null,
    newSession: (() -> Unit)? = null,
    server: (() -> Unit)? = null,
    projects: (() -> Unit)? = null,
    showAgents: (() -> Unit)? = null,
    forge: (() -> Unit)? = null,
    identify: (() -> Unit)? = null,
    icon: MachineIcon? = null,
    card: @Composable () -> Unit = {},
    machine: MachineSessions? = null,
    currentTime: () -> Long = System::currentTimeMillis,
) {
    val connected = state is MachineState.Connected
    val phase by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val now by
        produceState(currentTime(), directory, phase) {
            while (true) {
                val time = currentTime()
                value = time
                if (phase != Lifecycle.State.RESUMED) break
                val next =
                    directory.entities.values
                        .asSequence()
                        .mapNotNull { (it.data as? EntityData.Session)?.snoozedUntil }
                        .filter { it > time }
                        .minOrNull()
                delay(if (next == null) 60000L else minOf(60000L, next - time))
            }
        }
    val list = remember(directory, project, now) { directory.sessionList(project, now) }
    val actions = machine?.rowActions
    val menu = buildMap {
        if (!connected) put("Connect", connect)
        if (server != null) put("Server", server)
        if (identify != null) put("Name and icon…", identify)
        put("Connection settings", settings)
        if (projects != null) put("Projects", projects)
        if (showAgents != null) put("Agents", showAgents)
        if (forge != null) put("Forge", forge)
    }
    Column(Modifier.fillMaxSize().testTag("machine")) {
        Header(name, back, menu, icon)
        RowFailure(actions)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                ProjectFilter(list) {
                    filter(it)
                    listState.requestScrollToItem(0)
                }
            }
            if (machine != null) {
                val count =
                    directory.entities.values.firstNotNullOfOrNull {
                        (it.data as? EntityData.Machine)?.archivedSessions
                    }
                TextButton(
                    onClick = machine.archives::open,
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("archives"),
                ) {
                    Text("Archived sessions" + (count?.let { " ($it)" } ?: ""))
                }
            }
        }
        val hasProjects = list.projects.any { it.id != null }
        val action = newSession?.takeIf { hasProjects }
        Box(Modifier.fillMaxSize()) {
            LazyColumn(
                Modifier.fillMaxWidth().testTag("sessions"),
                state = listState,
                contentPadding = PaddingValues(bottom = if (hasProjects) 92.dp else 0.dp),
            ) {
                item {
                    Column(Modifier.padding(16.dp)) {
                        ConnectionStatus(state, !connected && directory.cursor != null)
                        if (state is MachineState.Incompatible) {
                            Text(
                                "The server on $name speaks protocol ${state.protocol}, and this app speaks protocol 1."
                            )
                            Text("Server version ${state.server.version.oneLine()}")
                        }
                        card()
                        if (directory.cursor != null) {
                            if (!hasProjects) Text("Add a project on $name to start a session.")
                            else if (
                                list.needsYou.isEmpty() &&
                                    list.others.isEmpty() &&
                                    list.snoozed.isEmpty()
                            )
                                Text(list.emptyText(name))
                        }
                    }
                }
                for ((heading, rows) in
                    listOf(
                        "Needs you (${list.needsYou.size})" to list.needsYou,
                        "Sessions" to list.others,
                        "Snoozed" to list.snoozed,
                    )) {
                    if (rows.isEmpty()) continue
                    item { SectionHeading(heading) }
                    items(rows, key = { it.id }) { row ->
                        SessionItem(
                            row,
                            row.agentName(agents),
                            now,
                            selected == row.id,
                            machine,
                            name,
                            directory.cursor?.epoch,
                            state as? MachineState.Connected,
                            open,
                        )
                    }
                }
            }
            if (action != null) {
                FloatingActionButton(
                    onClick = action,
                    modifier =
                        Modifier.align(Alignment.BottomEnd).padding(16.dp).testTag("new-session"),
                ) {
                    Text("New session", Modifier.padding(horizontal = 18.dp))
                }
            }
            SessionAnnouncements(list, listState, selected)
        }
    }
}

@Composable
private fun SectionHeading(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleMedium,
    )
}

@Composable
private fun ProjectFilter(list: SessionList, choose: (String?) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(
            onClick = { expanded = true },
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("project"),
        ) {
            Text("Project: ${list.chosen.label}", maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            CoverConversation()
            for (project in list.projects) {
                DropdownMenuItem(
                    text = { Text(project.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    onClick = {
                        expanded = false
                        choose(project.id)
                    },
                    modifier =
                        Modifier.heightIn(min = 48.dp)
                            .testTag(project.id?.let { "project-$it" } ?: "all-projects"),
                )
            }
        }
    }
}

@Composable
private fun BoxScope.SessionAnnouncements(
    list: SessionList,
    state: LazyListState,
    selected: String?,
) {
    val conversation by rememberUpdatedState(selected)
    val host = remember { SnackbarHostState() }
    val current by rememberUpdatedState(list)
    LaunchedEffect(state) {
        var previous = current
        var visible = emptyList<Any>()
        snapshotFlow { current to state.layoutInfo.visibleItemsInfo.map { it.key } }
            .collect { (next, keys) ->
                if (previous !== next) {
                    for (row in next.needsYou) {
                        if (
                            row.id != conversation &&
                                row.id in visible &&
                                (previous.others.any { it.id == row.id } ||
                                    previous.snoozed.any { it.id == row.id })
                        ) {
                            launch { host.showSnackbar(row.announcement) }
                        }
                    }
                }
                previous = next
                visible = keys
            }
    }
    SnackbarHost(host, Modifier.align(Alignment.BottomCenter))
}

@Composable
internal fun AgentLine(label: String, agent: String, style: TextStyle = LocalTextStyle.current) {
    Row {
        Text(
            label,
            Modifier.weight(1f, fill = false),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = style,
        )
        Text(" · ", style = style)
        Text(
            agent,
            Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = style,
        )
    }
}

@Composable
internal fun SessionItem(
    row: SessionRow,
    agent: String,
    now: Long,
    selected: Boolean,
    machine: MachineSessions?,
    name: String,
    epoch: String?,
    connection: MachineState.Connected?,
    open: (String) -> Unit,
) {
    HorizontalDivider()
    Surface(
        color =
            if (selected) MaterialTheme.colorScheme.secondaryContainer
            else MaterialTheme.colorScheme.surface
    ) {
        val section = row.session.section(now)
        var expanded by remember(machine, epoch, section, connection) { mutableStateOf(false) }
        val busy = machine?.rowActions?.busy(row.id) == true
        val watch =
            if (machine == null) row.session.pullRequest?.watch else machine.watching.rowWatch(row)
        val rowFocus = remember { FocusRequester() }
        val moreFocus = remember { FocusRequester() }
        var origin by remember { mutableStateOf<FocusRequester?>(null) }
        fun more(source: FocusRequester) {
            if (!busy) {
                origin = source
                expanded = true
            }
        }
        LaunchedEffect(expanded) {
            if (!expanded) {
                origin?.requestFocus()
                origin = null
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(
                Modifier.weight(1f)
                    .heightIn(min = 48.dp)
                    .testTag("session-${row.id}")
                    .focusRequester(rowFocus)
                    .combinedClickable(onLongClick = { more(rowFocus) }, onClick = { open(row.id) })
                    .semantics { this.selected = selected }
                    .clearAndSetSemantics { contentDescription = row.label(agent, watch?.state) }
                    .padding(16.dp)
            ) {
                val typography = MaterialTheme.typography
                if (row.background == null) {
                    Text(
                        row.title,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = typography.titleMedium,
                    )
                    AgentLine(row.project, agent, typography.bodyMedium)
                } else {
                    AgentLine(row.title, agent, typography.titleMedium)
                    Text(
                        remember(row.background) { revealHidden(row.background) },
                        inlineContent = marks,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = typography.bodyMedium,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val color = LocalWhalesharkColors.current[row.status.color]
                    if (
                        row.session.state == SessionState.WORKING ||
                            row.session.state == SessionState.NEEDS_YOU
                    ) {
                        if (!ValueAnimator.areAnimatorsEnabled())
                            CircularProgressIndicator(
                                progress = { 0.75f },
                                modifier = Modifier.size(16.dp),
                                color = color,
                                strokeWidth = 2.dp,
                            )
                        else
                            CircularProgressIndicator(
                                Modifier.size(16.dp),
                                color = color,
                                strokeWidth = 2.dp,
                            )
                        Spacer(Modifier.width(8.dp))
                    }
                    if (row.session.unread) Text("● ", color = MaterialTheme.colorScheme.primary)
                    if (row.session.pinnedAt != null) Text("Pinned · ")
                    Text(row.status.words, Modifier.weight(1f), color = color)
                    row.session.pullRequest?.let { Badge { Text("#${it.number}") } }
                    Text(ago(row.at, now), style = MaterialTheme.typography.labelMedium)
                }
            }
            IconButton(
                onClick = { more(moreFocus) },
                enabled = !busy,
                modifier =
                    Modifier.size(48.dp)
                        .focusRequester(moreFocus)
                        .testTag("more-${row.id}")
                        .semantics {
                            contentDescription = "More actions for ${row.isolatedTitle}"
                        },
            ) {
                Icon(LineIcons.ellipsisVertical, contentDescription = null, Modifier.size(20.dp))
            }
        }
        if (expanded) {
            val target = remember {
                if (machine != null && connection != null && epoch != null)
                    RowTarget(machine, connection, epoch, row, section)
                else null
            }
            RowMenu(row, section, name, target) { expanded = false }
        }
    }
}

@Composable
internal fun RowFailure(actions: RowActions?) {
    actions?.failure?.let { message ->
        Row(
            Modifier.padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                message,
                Modifier.weight(1f)
                    .heightIn(max = 88.dp)
                    .verticalScroll(rememberScrollState())
                    .semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                color = MaterialTheme.colorScheme.error,
            )
            IconAction(
                LineIcons.x,
                "Dismiss",
                "dismiss-row-failure",
                onClick = actions::dismissFailure,
            )
        }
    }
}
