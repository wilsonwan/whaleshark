package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

internal fun String.marked() = buildString {
    for (char in this@marked) {
        if (char.isISOControl() || char in hiddenCharacters) {
            append("⟨U+")
            append(char.code.toString(16).uppercase().padStart(4, '0'))
            append("⟩")
        } else append(char)
    }
}

internal fun DirectorySnapshot.projects() =
    entities.values
        .mapNotNull {
            Project(it.id, it.data as? EntityData.Project ?: return@mapNotNull null)
        }
        .sortedWith(
            compareBy<Project, String>(String.CASE_INSENSITIVE_ORDER) { it.data.name }
                .thenBy { it.id }
        )

/**
 * The projects of all [machines], or of the one the person chose here. The open page and the ways
 * to add a project are those of [machine], which [pick] changes.
 */
@Composable
internal fun ProjectsScreen(
    machine: Machine,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
    leave: () -> Unit,
) {
    val directories = machines.map { key(it.entry.id) { it.entry.id to it.directory() } }
    val automatic = orderedProjects(machines, directories)
    val connections = machines.mapNotNull { key(it.entry.id) { it.state() as? Connected } }
    val order = rememberFolderOrder(automatic, connections)
    val joined = order?.folders ?: automatic
    val list = rememberLazyListState()
    val chosen = rememberSaveable { mutableStateOf<String?>(null) }
    val directory = directories.find { it.first == machine.entry.id }?.second ?: return
    val epoch = directory.cursor?.epoch
    val projects = machine.sessions?.projects
    val adder = projects?.adder
    val sheet = projects?.editor?.takeIf { it.epoch == epoch }
    val open = sheet?.let { joined.find { one -> one.on(machine.entry.id)?.id == it.id } }
    if (sheet != null && open != null)
        key(machine.entry.id, sheet) {
            ProjectPage(machine, sheet, open, joined, machines, order, chosen.value, leave)
        }
    else if (adder != null) {
        val trusting = adder.trusting?.let { id -> directory.project(id)?.let { id to it } }
        val withoutCommit = adder.withoutCommit?.noCommit
        val title =
            when {
                withoutCommit != null -> "No first commit yet"
                trusting != null -> "Trust this folder?"
                else -> "Add a folder"
            }
        val place: @Composable () -> Unit = { PlaceLine("on ${machine.name}", null) }
        Page(
            title,
            leave,
            Modifier.testTag("projects"),
            detail = place.takeIf { machines.size == 1 },
        ) {
            val connection = machine.state() as? Connected
            if (connection == null || epoch == null)
                Column(statusRoom) { ConnectionStatus(machine.state(), epoch != null) }
            if (withoutCommit != null)
                return@Page FirstCommitStep(
                    withoutCommit,
                    machine.name,
                    connection != null && !projects.adding,
                ) {
                    connection?.let(projects::goOn)
                }
            if (trusting != null) {
                val (id, project) = trusting
                return@Page TrustStep(projects, id, project, connection != null)
            }
            val connected = machines.filter {
                it === machine || key(it.entry.id) { it.state() } is Connected
            }
            ConnectionChip(connected, machine, chipRoom, enabled = !projects.adding) { id ->
                val other = machines.find { it.entry.id == id }?.sessions?.projects
                if (other != null && other !== projects) {
                    projects.addOn(other)
                    pick(id)
                }
            }
            val others = machines.filter { it !== machine }
            key(machine.entry.id) {
                if (adder.looksElsewhere)
                    FolderScreen(adder.folders, machine.sessions, connection, directory, others)
                else
                    FindProject(
                        adder,
                        machine.sessions,
                        machine.name,
                        connection,
                        directory,
                        others,
                    )
            }
        }
    } else ProjectRows(machine, machines, joined, order, list, chosen, pick, back)
}

private val statusRoom = Modifier.padding(start = 20.dp, top = 12.dp, end = 20.dp, bottom = 4.dp)
private val chipRoom = Modifier.padding(start = 16.dp, top = 8.dp, end = 16.dp)

@Composable
private fun ProjectRows(
    machine: Machine,
    machines: List<Machine>,
    joined: List<JoinedProject>,
    order: FolderOrder?,
    list: LazyListState,
    chosen: MutableState<String?>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
) {
    val several = machines.size > 1
    val only = if (several) machines.find { it.entry.id == chosen.value } else machine
    val states = machines.associateWith { key(it.entry.id) { it.state() } }
    val known = machines.filter { key(it.entry.id) { it.directory() }.cursor != null }
    fun ready(one: Machine) = states[one] is Connected && one in known
    val adds = only ?: machine.takeIf(::ready) ?: machines.find(::ready)
    Page(
        "Folders",
        back,
        Modifier.testTag("projects"),
        actions =
            listOf(
                HeaderAction(
                    LineIcons.plus,
                    "Add a folder",
                    "add-project",
                    adds != null && ready(adds),
                ) {
                    adds?.sessions?.projects?.add()
                    adds?.let { pick(it.entry.id) }
                }
            ),
    ) {
        ConnectionChip(machines, only, chipRoom, all = { chosen.value = null }) {
            chosen.value = it
        }
        if (only != null && !ready(only))
            Column(statusRoom) { ConnectionStatus(states[only], only in known) }
        val unknown = machines - known.toSet()
        if (only == null && unknown.isNotEmpty())
            Caption(
                "Folders that are only on ${unknown.joinToString(" or ") { it.name }} show once it is connected.",
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("projects-missing"),
            )
        val rows = if (only == null) joined else joined.filter { it.on(only.entry.id) != null }
        val shownKeys = joined.mapNotNullTo(mutableSetOf()) { it.way?.key }
        ListNotices {
            for (one in listOfNotNull(only).ifEmpty { machines }) key(one.entry.id) {
                one.sessions?.let { sessions ->
                    val connection = states[one] as? Connected
                    val room = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                    CloneNotices(
                        sessions,
                        connection,
                        room,
                        one.name.takeIf { several },
                        apart = true,
                    )
                    NotBrought(sessions, connection, room, shownKeys)
                }
            }
        }
        if (rows.isEmpty() && (only?.let(::ready) ?: known.any(::ready)))
            Quiet(
                LineIcons.folder,
                if (only == null) "No folders yet." else "No folders on ${only.name} yet.",
            )
        val waiting by toBring(machines).collectAsState()
        val offered =
            if (only == null || !several) emptyList()
            else joined.filter { it.on(only.entry.id) == null && it.way != null }
        LazyColumn(Modifier.testTag("project-list"), list, PaddingValues(vertical = 8.dp)) {
            val (active, archived) = rows.partition { !it.archived }
            if (order != null) item("folder-order") { FolderOrderChoice(order, active + archived) }
            items(active + archived, key = { it.id }) { project ->
                if (project === archived.firstOrNull()) Group("Archived")
                val lead =
                    only
                        ?: machines
                            .filter { project.on(it.entry.id) != null }
                            .let { on ->
                                on.find(::ready) ?: on.first()
                            }
                val data = checkNotNull(project.on(lead.entry.id))
                val open = {
                    val epoch = lead.sessions?.link?.directory?.snapshot?.value?.cursor?.epoch
                    if (epoch != null) {
                        pick(lead.entry.id)
                        lead.sessions.projects.open(data.id, epoch)
                    }
                }
                val archive = project.folderArchive(machines)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) {
                        if (only != null) ProjectRow(lead.sessions, data, open)
                        else {
                            val coming = waiting.filter { it.key == project.way?.key }
                            JoinedRow(lead.sessions, project, data.id, machines, coming, open)
                        }
                    }
                    if (archive?.restore == true)
                        Action(
                            "Bring back",
                            "restore-folder-${data.id}",
                            Modifier.padding(end = 20.dp),
                            enabled = archive.enabled,
                            onClick = archive.change,
                        )
                }
                if (archive?.restore == true)
                    archive.problem?.let {
                        Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) }
                    }
            }
            if (only != null && offered.isNotEmpty())
                item("offers") { Offers(only, offered, machines, waiting) }
        }
    }
}

@Composable
private fun FolderOrderChoice(order: FolderOrder, visible: List<JoinedProject>) {
    val reading = LocalReading.current
    var failed by remember(order) { mutableStateOf(false) }
    Group(
        "Folder order",
        "Automatic puts pinned folders first. Manual keeps folders where you put them.",
    )
    Segments(
        listOf(Segment("Automatic", "folder-automatic"), Segment("Manual", "folder-manual")),
        if (order.manual) 1 else 0,
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        stacks = true,
    ) { selected ->
        if (selected == 0) {
            failed = false
            reading.automaticFolders()
        } else if (!order.manual) failed = !reading.arrangeFolders(order.capture(visible))
    }
    if (failed || order.full)
        Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(ORDER_TOO_LARGE) }
}

private val nothingToBring = MutableStateFlow(emptyList<Bringing>())

private fun toBring(machines: List<Machine>): StateFlow<List<Bringing>> =
    machines.firstNotNullOfOrNull { it.sessions }?.bringing?.list?.all ?: nothingToBring

/** What the other computers of the person have and [machine] does not, to add there. */
@Composable
private fun Offers(
    machine: Machine,
    offered: List<JoinedProject>,
    machines: List<Machine>,
    waiting: List<Bringing>,
) {
    val sessions = machine.sessions ?: return
    val list = sessions.bringing.list
    val id = machine.entry.id
    fun coming(project: JoinedProject) = waiting.find {
        it.machine == id && it.key == project.way?.key
    }
    fun add(project: JoinedProject) = project.way?.let { list.bring(listOf(id), project.name, it) }
    Column(Modifier.testTag("project-offers")) {
        Group("On your other computers")
        for (project in offered) key(project.id) {
            val on = machines.first { project.on(it.entry.id) != null }
            val coming = coming(project)
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 60.dp)
                    .padding(horizontal = 20.dp, vertical = 9.dp),
                Arrangement.spacedBy(13.dp),
                if (coming == null) Alignment.CenterVertically else Alignment.Top,
            ) {
                ProjectMark(
                    on.sessions,
                    project.on(on.entry.id)?.id,
                    project.name,
                    if (coming == null) Modifier else Modifier.padding(top = 3.dp),
                )
                Column(Modifier.weight(1f)) {
                    Text(
                        project.name.marked(),
                        fontWeight = FontWeight.Medium,
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Caption(project.address?.marked() ?: project.computers(machines))
                    if (coming != null)
                        BringingState(sessions, coming, machine.state() is Connected)
                }
                if (coming == null)
                    Action(
                        "Add",
                        "offer-${project.id}",
                        Modifier.semantics {
                            contentDescription = "Add ${project.name.marked()} on ${machine.name}"
                        },
                        look = Look.TONAL,
                    ) {
                        add(project)
                    }
            }
        }
        val missing = offered.filter { coming(it) == null }
        if (missing.size > 1)
            Action("Add all", "offer-all", Modifier.padding(horizontal = 20.dp)) {
                missing.forEach(::add)
            }
    }
}

internal fun JoinedProject.computers(machines: List<Machine>) =
    machines.filter { on(it.entry.id) != null }.joinToString { it.name }

@Composable
private fun JoinedRow(
    sessions: MachineSessions?,
    project: JoinedProject,
    id: String,
    machines: List<Machine>,
    coming: List<Bringing>,
    open: () -> Unit,
) {
    fun names(some: List<Bringing>) = some.mapNotNull { entry ->
        machines.find { it.entry.id == entry.machine }?.name
    }
    val (failed, waiting) = coming.partition { it.failure != null }
    val on =
        listOfNotNull(
                project.computers(machines),
                names(waiting).ifEmpty { null }?.let { "Coming to ${it.joinToString()}" },
            )
            .joinToString(" · ")
    val problem = names(failed).ifEmpty { null }?.let { "Not added on ${it.joinToString()}" }
    RowOfProject(
        sessions,
        id,
        project.name,
        listOfNotNull(on, problem),
        open,
    ) {
        Text(
            buildAnnotatedString {
                append(on)
                if (problem != null) {
                    append(" · ")
                    withStyle(SpanStyle(MaterialTheme.colorScheme.error)) { append(problem) }
                }
            },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
private fun ProjectRow(
    sessions: MachineSessions?,
    project: Project,
    open: () -> Unit,
) {
    val path = project.data.path.marked()
    RowOfProject(
        sessions,
        project.id,
        project.data.name,
        listOf(path),
        open,
    ) {
        Text(
            path,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.MiddleEllipsis,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

/** [words] are what a screen reader says after the name. */
@Composable
private fun RowOfProject(
    sessions: MachineSessions?,
    id: String,
    projectName: String,
    words: List<String>,
    open: () -> Unit,
    detail: @Composable () -> Unit,
) {
    val name = projectName.marked()
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 60.dp)
            .background(colors.surfaceBright)
            .testTag("project-row-$id")
            .clickable(onClick = open)
            .clearAndSetSemantics {
                contentDescription = (listOf(name) + words).joinToString(", ")
            }
            .padding(horizontal = 20.dp, vertical = 9.dp),
        Arrangement.spacedBy(13.dp),
    ) {
        ProjectMark(sessions, id, projectName, Modifier.padding(top = 3.dp))
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Text(
                name,
                fontWeight = FontWeight.Medium,
                style = MaterialTheme.typography.bodyLarge,
            )
            detail()
        }
    }
}

@Composable
internal fun ProjectField(
    draft: Draft,
    label: String,
    tag: String,
    enabled: Boolean,
    edit: (String) -> Unit,
    action: String,
    canSubmit: Boolean,
    problem: String?,
    submit: () -> Unit,
) {
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        OutlinedTextField(
            value = draft.text,
            onValueChange = edit,
            enabled = enabled,
            label = { Text(label) },
            singleLine = true,
            modifier =
                Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag).onPreviewKeyEvent {
                    if (it.key != Key.Enter && it.key != Key.NumPadEnter) false
                    else {
                        if (
                            it.type == KeyEventType.KeyDown &&
                                it.nativeKeyEvent.repeatCount == 0 &&
                                canSubmit
                        )
                            submit()
                        true
                    }
                },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (canSubmit) submit() }),
            isError = problem != null,
        )
    }
    if (draft.text.any { it.isISOControl() || it in hiddenCharacters }) Text(draft.text.marked())
    if (problem != null) MessageLine(problem)
    Action(action, "$tag-submit", enabled = canSubmit, look = Look.FILLED, onClick = submit)
}
