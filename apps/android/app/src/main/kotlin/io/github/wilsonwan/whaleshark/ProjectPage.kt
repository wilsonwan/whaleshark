package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MAX_RENAME_INPUT
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.projectName
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val TRUST_WORDS =
    "A trusted project's own agent settings, hooks and MCP servers run when an agent starts there."

private val side = Modifier.padding(horizontal = 20.dp)

/** The page of the project that is open on [machine], with every computer that has it. */
@Composable
internal fun ProjectPage(
    machine: Machine,
    sheet: ProjectEditor,
    project: JoinedProject,
    all: List<JoinedProject>,
    machines: List<Machine>,
    back: () -> Unit,
) {
    val projects = machine.sessions?.projects ?: return
    val data = project.on(machine.entry.id)?.data ?: return
    val connection = machine.state() as? Connected
    val busy = projects.busy(sheet.id)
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
    val isJoinedByName = project.address == null && project.places.size > 1
    val isKeptApart =
        project.apart && all.any { it !== project && it.sharedKey == project.sharedKey }
    val menu = buildList {
        add(
            MenuEntry("Rename", LineIcons.pencil, enabled = enabled, tag = "rename-project") {
                sheet.error = null
                sheet.rename = Draft(data.name)
            }
        )
        if (isJoinedByName)
            add(
                MenuEntry(
                    "These are different projects",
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
                    "These are the same project",
                    LineIcons.gitMerge,
                    enabled = enabled,
                    tag = "join-again",
                ) {
                    everywhere { on, id -> on.setApart(id, false, ::failed) }
                }
            )
        add(
            MenuEntry(
                "Remove project…",
                LineIcons.trash,
                divided = true,
                enabled = enabled,
                alert = true,
                tag = "remove-project",
            ) {
                if (project.places.size > 1) sheet.removing = true
                else projects.askRemoval(sheet.id)
            }
        )
    }
    Page(data.name.marked(), back, Modifier.testTag("project-page"), menu) {
        Column(
            Modifier.weight(1f)
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(top = 16.dp, bottom = 8.dp),
            Arrangement.spacedBy(4.dp),
        ) {
            if (busy) LinearProgressIndicator(side.fillMaxWidth())
            sheet.rename?.let { draft ->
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
            sheet.error?.let { Box(side) { MessageLine(it) } }
            if (several) {
                project.address?.let { Caption(it.marked(), side) }
                Computers(project, sheet, machines)
            } else {
                Caption(data.path.marked(), side)
                data.trust?.let { trust ->
                    Group("Trust", TRUST_WORDS)
                    TrustChoices(trust, enabled) {
                        sheet.error = null
                        projects.setTrust(sheet.id, it, ::failed)
                    }
                }
            }
        }
    }
    if (sheet.removing) RemoveJoinedDialog(projects, sheet, project, machines)
    else
        projects.removal
            ?.takeIf { it.id == sheet.id }
            ?.let { RemoveProjectDialog(projects, it, data, connection) }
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
private fun Computers(project: JoinedProject, sheet: ProjectEditor, machines: List<Machine>) {
    Group("Computers")
    val (here, missing) = machines.partition { project.on(it.entry.id) != null }
    for (machine in here) key(machine.entry.id) {
        val data = checkNotNull(project.on(machine.entry.id)).data
        val connected = machine.state() is Connected
        NavRow(
            machine.name,
            "project-on-${machine.entry.id}",
            detail = data.path.marked(),
            value = if (connected) data.trust?.words else "Not connected",
            enabled = connected && data.trust != null,
            leading = { ConnectionIcon(machine.icon) },
        ) {
            sheet.error = null
            sheet.trusting = machine.entry.id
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
    if (trust != null && projects != null)
        Sheet("Trust on ${chosen.name}", { sheet.trusting = null }) {
            TrustChoices(trust, chosen.state() is Connected && !projects.busy(place.id)) {
                sheet.trusting = null
                projects.setTrust(place.id, it) { message -> sheet.error = message }
            }
            Caption(TRUST_WORDS, side.padding(vertical = 12.dp))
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

@Composable
private fun TrustChoices(
    current: ProjectTrust,
    enabled: Boolean,
    choose: (ProjectTrust) -> Unit,
) {
    Column(Modifier.selectableGroup().semantics { contentDescription = "Trust" }) {
        for (trust in ProjectTrust.entries) {
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("trust-${trust.wire}")
                    .selectable(trust == current, enabled, Role.RadioButton) { choose(trust) }
                    .then(side),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                RadioButton(trust == current, null, enabled = enabled)
                Text(trust.words)
            }
        }
    }
}
