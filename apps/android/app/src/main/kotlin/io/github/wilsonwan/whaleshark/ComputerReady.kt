package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.BringWay
import io.github.wilsonwan.whaleshark.protocol.PROJECT_PLACES
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.bringWay
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.pageTitle

private const val SHOWN_AT_FIRST = 5

/**
 * The page of a computer that was added: what it still waits for, and once it is connected what the
 * person may do there. [open] shows another page over this one.
 */
@Composable
internal fun ComputerReady(
    machine: Machine,
    machines: List<Machine>,
    notices: StartNotices?,
    open: (page: String) -> Unit,
    done: () -> Unit,
) {
    val sessions = machine.sessions
    val state = machine.state()
    val connection = state as? Connected
    val setups = sessions?.setups
    RetainedEffect(setups) {
        setups?.open()
        onRetire { setups?.leave() }
    }
    val setup = setups?.view
    val computer = machine.server?.let { key(it) { it.view() } }
    when {
        setup != null ->
            key(setup) { AgentSetupScreen(sessions, setup, connection, machine.name.marked()) }
        machine.server != null && computer != null && computer.installsNext(state) ->
            InstallPage(machine.name, machine.server, computer, done) { open("connection") }
        connection == null || sessions == null ->
            StepPage(
                if (loads(state)) "Connecting to ${machine.name}…"
                else "${machine.name} is not connected",
                AnnotatedString(notConnected(machine.name, state).orEmpty()),
                {
                    MainAction("Open the connection", "start-connection") { open("connection") }
                },
                later = done,
            )
        else -> Ready(machine, sessions, connection, machines, notices, open, done)
    }
}

private fun notConnected(name: String, state: MachineState?): String? =
    when (state) {
        is MachineState.Failed -> state.message.oneLine()
        is MachineState.Reconnecting -> state.lastFailure.oneLine()
        MachineState.Idle -> null
        else -> trouble(name, state)?.text?.plus(".")
    }

@Composable
private fun Ready(
    machine: Machine,
    sessions: MachineSessions,
    connection: Connected,
    machines: List<Machine>,
    notices: StartNotices?,
    open: (page: String) -> Unit,
    done: () -> Unit,
) {
    Column(Modifier.fillMaxSize().bottomInset().testTag("computer-ready")) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Heading(machine.name.marked())
            Group("Agents")
            Column(
                Modifier.fillMaxWidth()
                    .height(156.dp)
                    .testTag("ready-agents")
                    .verticalScroll(rememberScrollState())
            ) {
                Agents(sessions, connection)
            }
            if (machines.size == 1) Permissions(sessions, machine)
            Folders(machine, sessions, connection, machines) { open("projects") }
            if (notices != null) ThisPhone(notices)
        }
        Column(Modifier.padding(horizontal = 24.dp, vertical = 12.dp)) {
            MainAction("Done", "ready-done", onClick = done)
        }
    }
}

@Composable
private fun Heading(name: String) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().padding(start = 24.dp, top = 40.dp, end = 24.dp, bottom = 8.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.padding(bottom = 8.dp)
                .size(56.dp)
                .background(colors.tertiary.copy(alpha = 0.12f), RoundedCornerShape(16.dp)),
            Alignment.Center,
        ) {
            Icon(LineIcons.check, null, Modifier.size(28.dp), tint = colors.tertiary)
        }
        Text(
            "$name is ready",
            Modifier.semantics { heading() }.testTag("ready-title"),
            style = pageTitle,
            textAlign = TextAlign.Center,
        )
        Text(
            "Agents work on $name, also when this phone is off.",
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.bodyLarge.copy(lineBreak = LineBreak.Heading),
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun Agents(sessions: MachineSessions, connection: Connected) {
    val agents = sessions.agents
    LaunchedEffect(connection, agents) { agents.refresh(connection) }
    val preferences = sessions.agentPreferences.current
    val listed = agents.listed(connection)?.filter { !preferences.off(it.id) }
    var showsAll by rememberSaveable { mutableStateOf(false) }
    if (listed == null) {
        Box(Modifier.padding(horizontal = 20.dp)) {
            if (agents.current(connection) == null) Caption("Checking…")
            else AgentFailures(sessions, connection, null)
        }
        return
    }
    val (missing, found) =
        listed.partition {
            it.state == AgentState.MISSING && sessions.setups.installWords(it) == null
        }
    val shown = if (showsAll || found.isEmpty()) found + missing else found
    UpdateAll(sessions.setups, connection, sessions.setups.updates(shown))
    for (agent in shown) key(agent.id) { AgentRow(sessions, agent, connection) }
    if (shown.size < listed.size)
        Action("More agents", "ready-more-agents", Modifier.padding(horizontal = 16.dp)) {
            showsAll = true
        }
}

@Composable
private fun AgentRow(sessions: MachineSessions, agent: Agent, connection: Connected) {
    val setups = sessions.setups
    val isReady = agent.isReady && !agent.signInUnknown
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag("ready-agent-${agent.id}")) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            AgentIcon(agent.id, size = 24.dp)
            Text(
                agent.displayName.marked(),
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyLarge,
            )
            if (setups.busyWords(agent) != null) AgentStatus(agent, setups)
            else if (isReady || !setups.offersNext(agent))
                Text(
                    if (isReady) "Ready" else setups.words(agent),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            if (!isReady) AgentAction(sessions, agent, connection)
        }
        if (!isReady) Column(Modifier.padding(start = 40.dp)) { AgentNote(setups, agent) }
    }
}

/** How much agents may do there, for a person who has no other place where they saw it. */
@Composable
private fun Permissions(sessions: MachineSessions, machine: Machine) {
    val settings = machine.settings() ?: return
    val writer = sessions.serverSettings
    var chooses by rememberSaveable { mutableStateOf(false) }
    NavRow(
        "Permissions",
        "ready-permissions",
        value = settings.defaultPermissionMode.modeName(),
        enabled = !writer.saving,
    ) {
        chooses = true
    }
    writer.failure?.let { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
    if (chooses)
        DefaultModeSheet(settings.defaultPermissionMode, { chooses = false }) {
            writer.save(SettingsChange(defaultPermissionMode = it))
        }
}

/** The [entries] with those that were among them before, so that a row stays after its Add. */
@Composable
private fun <T> kept(entries: List<T>, idOf: (T) -> String): List<T> {
    val all = remember { mutableStateMapOf<String, T>() }
    val order = remember { mutableStateListOf<String>() }
    SideEffect {
        for (entry in entries) if (all.put(idOf(entry), entry) == null) order.add(idOf(entry))
    }
    val known = order.mapNotNull(all::get)
    return known + entries.filter { idOf(it) !in all }
}

/** What can become a project on [machine]: those of the other computers, and folders of its own. */
@Composable
private fun Folders(
    machine: Machine,
    sessions: MachineSessions,
    connection: Connected,
    machines: List<Machine>,
    openAdder: () -> Unit,
) {
    val id = machine.entry.id
    val finder = retain(sessions) { ProjectFinder(sessions) }
    LaunchedEffect(connection, finder) {
        if (PROJECT_PLACES in connection.features) finder.readPlaces(connection)
    }
    val directories = machines.map { key(it.entry.id) { it.entry.id to it.directory() } }
    val directory = directories.first { it.first == id }.second
    val joined = remember(directories) { joinProjects(directories) }
    val here = remember(directory) { directory.projects() }
    val places = finder.places
    val before =
        kept(
            places
                ?.before
                .orEmpty()
                .filter { place -> here.none { it.data.path == place.path } }
                .map { foundFolder(it.path, places?.home, it.used) },
            FoundFolder::path,
        )
    val names = before.mapTo(mutableSetOf()) { it.name }
    val offered =
        kept(joined.filter { it.on(id) == null && it.way != null }) { it.way?.key.orEmpty() }
            .filter { project -> (project.way as? BringWay.Folder)?.name !in names }
            .pinsFirst(machines)
    var showsAll by rememberSaveable { mutableStateOf(false) }
    var failure by remember { mutableStateOf<Pair<String, String>?>(null) }
    val waiting by sessions.bringing.list.all.collectAsState()

    Group("Folders")
    val rows = buildList {
        for (project in offered) add(
            project.way?.key.orEmpty() to
                @Composable {
                    val way = checkNotNull(project.way)
                    val coming = waiting.find { it.machine == id && it.key == way.key }
                    val place = project.places.first()
                    FolderRow(
                        project.name.marked(),
                        project.address?.marked() ?: project.computers(machines),
                        "ready-project-${way.key}",
                        isHere =
                            here.any {
                                bringWay(it.data.sharedKey, it.data.address)?.key == way.key
                            },
                        icon = {
                            ProjectMark(
                                machines.find { it.entry.id == place.machine }?.sessions,
                                place.project.id,
                                project.name,
                                size = 24.dp,
                            )
                        },
                        state = coming?.let { { BringingState(sessions, it, true) } },
                    ) {
                        sessions.bringing.list.bring(listOf(id), project.name, way)
                    }
                }
        )
        for (folder in before) add(
            folder.path to
                @Composable {
                    val used =
                        folder.used?.let { at ->
                            remember(at) { daysAgo(at, System.currentTimeMillis()) }
                        }
                    FolderRow(
                        folder.name.marked(),
                        listOfNotNull(folder.shown.marked(), used).joinToString(" · "),
                        "ready-folder-${folder.path}",
                        isHere = here.any { it.data.path == folder.path },
                        enabled = !sessions.projects.busy(folder.path),
                        icon = {
                            Box(Modifier.size(24.dp), Alignment.Center) {
                                RowIcon(LineIcons.folder)
                            }
                        },
                        state =
                            failure
                                ?.takeIf { it.first == folder.path }
                                ?.let { { MessageLine(it.second) } },
                        keepsButton = true,
                    ) {
                        failure = null
                        sessions.projects.addHere(folder.path) { failure = folder.path to it }
                    }
                }
        )
    }
    for ((name, row) in if (showsAll) rows else rows.take(SHOWN_AT_FIRST)) key(name) { row() }
    if (!showsAll && rows.size > SHOWN_AT_FIRST)
        Action("Show all ${rows.size}", "ready-all-folders", Modifier.padding(horizontal = 16.dp)) {
            showsAll = true
        }
    NavRow("Another folder", "ready-another-folder", LineIcons.folderPlus) {
        sessions.projects.add(opensSession = false)
        openAdder()
    }
}

@Composable
private fun FolderRow(
    name: String,
    detail: String,
    tag: String,
    isHere: Boolean,
    enabled: Boolean = true,
    icon: @Composable () -> Unit,
    state: (@Composable () -> Unit)?,
    keepsButton: Boolean = false,
    add: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag(tag)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            icon()
            RowText(name, Modifier.weight(1f), detail)
            if (isHere)
                Text(
                    "Added",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            else if (state == null || keepsButton)
                Action(
                    "Add",
                    "$tag-add",
                    Modifier.semantics { contentDescription = "Add $name" },
                    enabled,
                    Look.TONAL,
                    onClick = add,
                )
        }
        if (!isHere && state != null) Box(Modifier.padding(start = 40.dp)) { state() }
    }
}

@Composable
private fun ThisPhone(notices: StartNotices) {
    Group("This phone")
    SwitchRow("Tell me when an agent needs me", "ready-notices", notices.allowed) {
        if (it && notices.askable) notices.ask() else notices.openSettings()
    }
    if (!notices.allowed) return
    if (!notices.background)
        NavRow(
            "Allow background use",
            "ready-background",
            "Without it, notices come late or not at all while the phone is idle.",
            onClick = notices.allowBackground,
        )
    else if (notices.samsung)
        Caption(
            "This phone may still put the app to sleep. Settings, under Notifications, tells you how to stop that.",
            Modifier.padding(horizontal = 20.dp),
        )
}
