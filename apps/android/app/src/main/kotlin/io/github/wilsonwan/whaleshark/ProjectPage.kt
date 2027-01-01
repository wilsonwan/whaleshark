package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_PINS
import io.github.wilsonwan.whaleshark.protocol.MAX_RENAME_INPUT
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.protocol.REPOSITORY_DEFAULTS
import io.github.wilsonwan.whaleshark.protocol.projectName
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val side = Modifier.padding(horizontal = 20.dp)

private fun folderMoves(index: Int, last: Int, move: (Int) -> Unit) =
    listOf(
        MenuEntry("Move up", LineIcons.arrowUp, enabled = index > 0) { move(index - 1) },
        MenuEntry("Move down", LineIcons.arrowDown, enabled = index in 0 until last) {
            move(index + 1)
        },
    )

/** The page of the project that is open on [machine], with every computer that has it. */
@Composable
internal fun ProjectPage(
    machine: Machine,
    sheet: ProjectEditor,
    project: JoinedProject,
    all: List<JoinedProject>,
    machines: List<Machine>,
    order: FolderOrder?,
    only: String?,
    back: () -> Unit,
) {
    val projects = machine.sessions?.projects ?: return
    val data = project.on(machine.entry.id)?.data ?: return
    val archive = project.folderArchive(machines)
    val connection = machine.state() as? Connected
    val busy = projects.busy(sheet.id) || sheet.savingIcon
    val enabled = connection != null && !busy
    val several = machines.size > 1
    fun failed(message: String) {
        sheet.error = message
    }
    fun everywhere(change: (MachineProjects, String) -> Unit) {
        sheet.error = null
        for (place in project.places) machines
            .find { it.entry.id == place.machine }
            ?.takeIf { it.connected() != null }
            ?.sessions
            ?.let { change(it.projects, place.project.id) }
    }
    val reachable =
        project.places.mapNotNull { place ->
            val one = machines.find { it.entry.id == place.machine } ?: return@mapNotNull null
            val linked = key(one.entry.id) { one.state() as? Connected } ?: return@mapNotNull null
            StartPlace(one, checkNotNull(one.sessions), linked, place.project)
        }
    val keeping = reachable.filter { PROJECT_CHOICES in it.connection.features }
    val isJoinedByName = project.address == null && project.places.size > 1
    val isKeptApart =
        project.apart && all.any { it !== project && it.sharedKey == project.sharedKey }
    val reading = LocalReading.current
    val menu = buildList {
        if (reachable.any { FOLDER_PINS in it.connection.features }) {
            val pins = reading.pinnedFolders
            val positions = pins.pinPositions()
            val id = pins.getOrNull(project.rank(positions)) ?: project.pinKey
            val pinned = id in pins
            val next = if (pinned) pins.filterNot(project::matchesPin) else pins + id
            add(
                MenuEntry(
                    if (pinned) "Unpin" else "Pin",
                    LineIcons.pin,
                    enabled = pinned || Settings.canPin(next),
                    tag = "pin-folder",
                ) {
                    reading.setPins(next)
                }
            )
            if (pinned && order == null) {
                val enabledPins =
                    all.filter { folder ->
                            folder.places.any { place ->
                                val on = machines.find { it.entry.id == place.machine }
                                on?.connected()?.features?.contains(FOLDER_PINS) == true
                            }
                        }
                        .mapNotNull { pins.getOrNull(it.rank(positions)) }
                        .toSet()
                val visible = pins.filter { it in enabledPins }
                val index = visible.indexOf(id)
                addAll(
                    folderMoves(index, visible.lastIndex) { target ->
                        val to = next.indexOf(visible[target]) + if (target > index) 1 else 0
                        reading.setPins(next.toMutableList().apply { add(to, id) })
                    }
                )
            }
        }
        if (order != null) {
            val visible = all.filter {
                it.archived == project.archived && (only == null || it.on(only) != null)
            }
            val index = visible.indexOf(project)
            addAll(
                folderMoves(index, visible.lastIndex) { to ->
                    if (!reading.arrangeFolders(order.move(visible, index, to)))
                        failed(ORDER_TOO_LARGE)
                    else if (sheet.error == ORDER_TOO_LARGE) sheet.error = null
                }
            )
        }
        add(
            MenuEntry("Rename", LineIcons.pencil, enabled = enabled, tag = "rename-project") {
                sheet.error = null
                sheet.rename = Draft(data.name)
            }
        )
        if (keeping.isNotEmpty()) {
            add(
                MenuEntry("Change icon…", LineIcons.image, enabled = enabled, tag = "change-icon") {
                    sheet.error = null
                    sheet.resetIconFailure = null
                    sheet.iconDraft =
                        FolderIconDraft(data.name, keeping.first().project.data.iconChoice)
                }
            )
            if (keeping.any { !it.project.data.iconChoice.automatic })
                add(
                    MenuEntry(
                        "Use automatic icon",
                        LineIcons.rotateCcw,
                        enabled = enabled,
                        tag = "automatic-icon",
                    ) {
                        projects.setIcon(sheet, keeping, FolderIconChoice())
                    }
                )
        }
        if (isJoinedByName)
            add(
                MenuEntry(
                    "These are different folders",
                    LineIcons.gitBranch,
                    enabled = enabled,
                    tag = "keep-apart",
                ) {
                    everywhere { on, id -> on.setApart(id, true, ::failed) }
                }
            )
        if (isKeptApart)
            add(
                MenuEntry(
                    "These are the same folder",
                    LineIcons.gitMerge,
                    enabled = enabled,
                    tag = "join-again",
                ) {
                    everywhere { on, id -> on.setApart(id, false, ::failed) }
                }
            )
    }
    val sources = machines.map { key(it.entry.id) { it.source() } }
    val now = sessionClock(sources)
    val doors = LocalProjectDoors.current
    val sessionsMenu = rowMenu(sources, now) { id, row, to -> doors?.place?.invoke(id, row, to) }
    val saved = LocalReading.current.sessionPinOrder
    val rows = remember(project, sources, now, saved) { project.sessions(sources, now, saved) }
    val place = if (several) project.address else data.path
    Page(
        data.name.marked(),
        back,
        Modifier.testTag("project-page"),
        menu,
        detail = place?.let { { PlaceLine(it.marked(), null) } },
        mark = { ProjectMark(machine.sessions, sheet.id, data.name, size = 22.dp) },
    ) {
        sheet.resetIconFailure?.let { failure ->
            Column(side) {
                MessageLine(failure)
                Action(
                    "Try again",
                    "retry-automatic-icon",
                    enabled = enabled && keeping.isNotEmpty(),
                ) {
                    projects.setIcon(sheet, keeping, FolderIconChoice())
                }
            }
        }
        val scroll = rememberLazyListState()
        LaunchedEffect(sheet, sheet.focusAgent) {
            if (sheet.focusAgent != null) {
                withFrameNanos {}
                val after =
                    if (several) 0
                    else reachable.count { FOLDER_COMMANDS in it.connection.features }
                scroll.scrollToItem(
                    (scroll.layoutInfo.totalItemsCount - 1 - after).coerceAtLeast(0)
                )
            }
        }
        LazyColumn(
            Modifier.weight(1f).imePadding().testTag("project-rows"),
            state = scroll,
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            if (busy) item("busy") { LinearProgressIndicator(side.fillMaxWidth()) }
            if (!data.withoutFolder)
                item("saved-secrets") {
                    Column(side) {
                        SavedSecrets(
                            checkNotNull(machine.sessions),
                            connection,
                            checkNotNull(project.on(machine.entry.id)).id,
                            data,
                        )
                    }
                }
            if (!several && connection != null)
                item("relocate") {
                    Column(side) { RelocateFolder(checkNotNull(machine.sessions), sheet.id) }
                }
            sheet.rename?.let { draft ->
                item("rename") {
                    Column(side) {
                        Rename(draft, data, sheet, enabled, busy) {
                            val others =
                                project.places.mapNotNull { place ->
                                    machines
                                        .find { it.entry.id == place.machine && it !== machine }
                                        ?.takeIf { it.connected() != null }
                                        ?.sessions
                                        ?.let { it.projects to place.project.id }
                                }
                            connection?.let { projects.rename(sheet, it, others) }
                        }
                    }
                }
            }
            sheet.error?.let { item("error") { Box(side) { MessageLine(it) } } }
            if (connection != null && !data.archived)
                item("new-session") { NewSessionHere { projects.newSession(sheet.id) } }
            if (project.archived) item("archived") { Group("Archived") }
            if (archive != null)
                item("archive") {
                    Column(side.padding(vertical = 8.dp)) {
                        Caption(
                            if (archive.restore)
                                "Bring this folder back to the choices for new sessions."
                            else
                                "This folder will disappear from new-session choices. Its sessions and files will stay."
                        )
                        Action(
                            if (archive.restore) "Bring back" else "Archive folder",
                            "archive-folder",
                            enabled = archive.enabled,
                            onClick = archive.change,
                        )
                        archive.problem?.let { MessageLine(it) }
                    }
                }
            for (one in reachable) {
                if (REPOSITORY_DEFAULTS !in one.connection.features) continue
                val defaults = one.project.data.repositoryDefaults ?: continue
                defaults.error?.let { error ->
                    item("repository-error-${one.machine.entry.id}") {
                        Column(side) { MessageLine("${one.sessions.name} · $error") }
                    }
                }
                if (defaults.commands.isNotEmpty() && FOLDER_COMMANDS in one.connection.features)
                    item("commands-${one.machine.entry.id}") { FolderCommands(one, several) }
            }
            projectSessions(rows, sources, now, several, sheet, sessionsMenu)
            if (reachable.isNotEmpty())
                item("start") {
                    Column {
                        ProjectStart(sheet, projects, reachable, keeping, several)
                        if (!several) FolderAgents(reachable.first(), sheet)
                    }
                }
            for (place in project.places) {
                val host = machines.find { it.entry.id == place.machine }?.sessions ?: continue
                if (host.folderApprovalsSupported)
                    item("approvals-${place.machine}") {
                        FolderApprovalEntry(host, several, place.project.id)
                    }
            }
            for (one in reachable) {
                item("variables-${one.machine.entry.id}-${one.project.id}") {
                    FolderVariables(one, several)
                }
                if (
                    FOLDER_COMMANDS in one.connection.features &&
                        (REPOSITORY_DEFAULTS !in one.connection.features ||
                            one.project.data.repositoryDefaults?.commands.isNullOrEmpty())
                )
                    item("commands-${one.machine.entry.id}") {
                        FolderCommands(one, several)
                    }
            }
            if (several)
                item("computers") { Column { Computers(project, sheet, machines, reachable) } }
        }
    }
    sheet.iconDraft?.let { draft ->
        ProjectIconSheet(keeping, draft, sheet.savingIcon, { sheet.iconDraft = null }) {
            projects.setIcon(sheet, keeping, it)
        }
    }
}

@Composable
private fun Rename(
    draft: Draft,
    data: EntityData.Project,
    sheet: ProjectEditor,
    enabled: Boolean,
    busy: Boolean,
    submit: () -> Unit,
) {
    val name = projectName(draft.text)
    ProjectField(
        draft,
        "Name",
        "rename",
        !busy,
        sheet::edit,
        "Save",
        enabled && draft.attempted == null && name != null && name != data.name,
        draft.warning("Names", MAX_RENAME_INPUT)
            ?: if (name == null) "Enter 1 to 100 characters with no control characters." else null,
        submit,
    )
}

/** The computers that have the project, then those that it can come to. */
@Composable
private fun Computers(
    project: JoinedProject,
    sheet: ProjectEditor,
    machines: List<Machine>,
    reachable: List<StartPlace>,
) {
    Group("Computers")
    val (here, missing) = machines.partition { project.on(it.entry.id) != null }
    for (machine in here) key(machine.entry.id) {
        val data = checkNotNull(project.on(machine.entry.id)).data
        val connected = machine.state() is Connected
        NavRow(
            machine.name,
            "project-on-${machine.entry.id}",
            detail =
                listOfNotNull(
                        data.path.marked(),
                        data.trust?.takeIf { connected }?.let { "$OWN_SETTINGS: ${it.words}" },
                    )
                    .joinToString("\n"),
            value = if (connected) machine.startMode(data) else "Not connected",
            enabled = connected && data.trust != null,
            leading = { ConnectionIcon(machine.icon) },
            detailLines = 4,
        ) {
            sheet.error = null
            sheet.trusting = machine.entry.id
        }
        reachable.find { it.machine === machine }?.let { FolderAgents(it, sheet) }
        if (connected)
            Column(side) {
                RelocateFolder(
                    checkNotNull(machine.sessions),
                    checkNotNull(project.on(machine.entry.id)).id,
                )
            }
    }
    val way = project.way
    val list = machines.firstNotNullOfOrNull { it.sessions }?.bringing?.list
    if (way != null && list != null) {
        val waiting by list.all.collectAsState()
        fun coming(machine: Machine) = waiting.find {
            it.machine == machine.entry.id && it.key == way.key
        }
        for (machine in missing) key(machine.entry.id) {
            MissingComputer(machine, project.name, coming(machine)) {
                list.bring(listOf(machine.entry.id), project.name, way)
            }
        }
        val addable = missing.filter { coming(it) == null }
        if (addable.size > 1)
            Action("Add everywhere", "add-everywhere", side) {
                list.bring(addable.map { it.entry.id }, project.name, way)
            }
    }
    val chosen = here.find { it.entry.id == sheet.trusting }
    val place = chosen?.let { project.on(it.entry.id) }
    val trust = place?.data?.trust
    val projects = chosen?.sessions?.projects
    if (trust != null && projects != null) {
        val enabled = chosen.state() is Connected && !projects.busy(place.id)
        val failed: (String) -> Unit = { sheet.error = it }
        Sheet("On ${chosen.name}", { sheet.trusting = null }) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                if (chosen.startMode(place.data) != null) {
                    Group("Permissions")
                    ModeOptions(chosen, place.data, enabled) {
                        sheet.trusting = null
                        projects.setMode(place.id, it, failed)
                    }
                }
                Group(OWN_SETTINGS)
                TrustOptions(trust, enabled) {
                    sheet.trusting = null
                    projects.setTrust(place.id, it, failed)
                }
            }
        }
    }
}

@Composable
private fun MissingComputer(
    machine: Machine,
    project: String,
    coming: Bringing?,
    add: () -> Unit,
) {
    val sessions = machine.sessions
    Row(
        side.fillMaxWidth().heightIn(min = 56.dp).testTag("project-not-on-${machine.entry.id}"),
        Arrangement.spacedBy(16.dp),
        if (coming == null) Alignment.CenterVertically else Alignment.Top,
    ) {
        Box(Modifier.heightIn(min = 40.dp).widthIn(min = 24.dp), Alignment.Center) {
            ConnectionIcon(machine.icon)
        }
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(machine.name, style = MaterialTheme.typography.bodyLarge)
            if (coming != null && sessions != null)
                BringingState(sessions, coming, machine.state() is Connected)
        }
        if (coming == null)
            Action(
                "Add",
                "add-on-${machine.entry.id}",
                Modifier.semantics {
                    contentDescription = "Add ${project.marked()} on ${machine.name}"
                },
                look = Look.TONAL,
                onClick = add,
            )
    }
}
