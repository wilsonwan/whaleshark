package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal fun String.marked() = buildString {
    for (char in this@marked) {
        if (char.isISOControl() || char in hiddenCharacters) {
            append("⟨U+")
            append(char.code.toString(16).uppercase().padStart(4, '0'))
            append("⟩")
        } else append(char)
    }
}

internal val ProjectTrust.words
    get() =
        when (this) {
            ProjectTrust.ASK -> "Asks about trust"
            ProjectTrust.TRUSTED -> "Trusted"
            ProjectTrust.UNTRUSTED -> "Not trusted"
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

@Composable
internal fun ProjectsScreen(
    machine: Machine,
    back: (() -> Unit)?,
    leave: () -> Unit,
    choose: @Composable () -> Unit = {},
) {
    val state = machine.state()
    val connection = state as? Connected
    val directory = machine.directory()
    val epoch = directory.cursor?.epoch
    val projects = machine.sessions?.projects
    val browser = projects?.browser
    val list = rememberLazyListState()
    Page(
        if (browser == null) "Projects" else "Add a project",
        if (browser == null) back else leave,
        Modifier.testTag("projects"),
        actions =
            if (browser != null) emptyList()
            else
                listOf(
                    HeaderAction(
                        LineIcons.plus,
                        "Add a project",
                        "add-project",
                        connection != null && epoch != null,
                    ) {
                        projects?.browse()
                    }
                ),
    ) {
        if (browser == null) choose()
        if (connection == null || epoch == null) ConnectionStatus(state, epoch != null)
        if (browser != null) {
            FolderScreen(browser, machine.sessions, machine.name, connection, directory)
        } else {
            if (epoch != null && projects != null) {
                val rows = remember(directory) { directory.projects() }
                val highlighted = projects.highlight
                val index = rows.indexOfFirst { it.id == highlighted }
                LaunchedEffect(highlighted, index) { if (index >= 0) list.scrollToItem(index) }
                CloneNotices(
                    machine.sessions,
                    connection,
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
                if (rows.isEmpty() && connection != null) {
                    Quiet(LineIcons.folder, "No projects on ${machine.name} yet.")
                }
                LazyColumn(
                    Modifier.testTag("project-list"),
                    list,
                    PaddingValues(vertical = 8.dp),
                ) {
                    items(rows, key = { it.id }) { project ->
                        ProjectRow(machine.sessions, project, project.id == highlighted) {
                            projects.open(project.id, epoch)
                        }
                    }
                }
            }
        }
    }
    val sheet = projects?.editor ?: return
    val data = directory.project(sheet.id) ?: return
    if (sheet.epoch == epoch)
        Dialog(onDismissRequest = leave) {
            Surface(Modifier.testTag("project-sheet")) {
                Column(Modifier.imePadding().verticalScroll(rememberScrollState()).padding(12.dp)) {
                    Action("Back", "sheet-back", onClick = leave)
                    Text(data.name.marked(), style = MaterialTheme.typography.titleMedium)
                    Text(data.path.marked())
                    val busy = projects.busy(sheet.id)
                    val enabled = connection != null && !busy
                    val draft = sheet.rename
                    if (draft != null) {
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
                                ?: if (name == null)
                                    "Enter 1 to 100 characters with no control characters."
                                else null,
                        ) {
                            connection?.let { projects.change(sheet, it) }
                        }
                    } else {
                        Action("Rename", "rename-project", enabled = enabled) {
                            sheet.error = null
                            sheet.rename = Draft(data.name)
                        }
                        data.trust?.let { trust ->
                            TrustControl(trust, enabled) { choice ->
                                connection?.let { projects.change(sheet, it, choice) }
                            }
                        }
                        Action(
                            "Remove project…",
                            "remove-project",
                            enabled = enabled,
                            look = Look.DANGER,
                        ) {
                            connection?.let { projects.askRemoval(sheet, it) }
                        }
                    }
                    sheet.error?.let { MessageLine(it) }
                    if (busy) LinearProgressIndicator()
                }
            }
        }
    projects.removal
        ?.takeIf { it.id == sheet.id && it.epoch == epoch }
        ?.let { RemoveProjectDialog(projects, it, data, connection) }
}

@Composable
private fun ProjectRow(
    sessions: MachineSessions?,
    project: Project,
    highlighted: Boolean,
    open: () -> Unit,
) {
    val name = project.data.name.marked()
    val path = project.data.path.marked()
    val trust = project.data.trust?.words
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 60.dp)
            .background(if (highlighted) colors.secondaryContainer else colors.surfaceBright)
            .testTag("project-row-${project.id}")
            .clickable(onClick = open)
            .clearAndSetSemantics {
                contentDescription = listOfNotNull(name, path, trust).joinToString(", ")
                selected = highlighted
            }
            .padding(horizontal = 20.dp, vertical = 9.dp),
        Arrangement.spacedBy(13.dp),
    ) {
        ProjectMark(sessions, project.id, project.data.name, Modifier.padding(top = 3.dp))
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Row(Modifier, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                Text(
                    name,
                    Modifier.weight(1f),
                    fontWeight = FontWeight.Medium,
                    style = MaterialTheme.typography.bodyLarge,
                )
                if (trust != null)
                    Text(
                        trust,
                        color = colors.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
            }
            Text(
                path,
                color = colors.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun TrustControl(current: ProjectTrust, enabled: Boolean, choose: (ProjectTrust) -> Unit) {
    Text("Trust")
    Column(Modifier.selectableGroup().semantics { contentDescription = "Trust" }) {
        for (trust in ProjectTrust.entries) {
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("trust-${trust.wire}")
                    .selectable(trust == current, enabled, Role.RadioButton) { choose(trust) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(trust == current, null, enabled = enabled)
                Text(trust.words)
            }
        }
    }
    Text(
        "A trusted project's own agent settings, hooks and MCP servers run when an agent starts there."
    )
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
