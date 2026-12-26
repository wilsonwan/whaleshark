package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ProjectRemoval
import java.util.Locale

internal data class RemovalLine(val text: String, val folders: List<String> = emptyList())

private fun count(count: Long, one: String, many: String) =
    if (count == 1L) "1 $one" else "%,d $many".format(Locale.US, count)

internal fun ProjectRemoval.lines(): List<RemovalLine> = buildList {
    fun line(count: Long, one: String, many: String) {
        if (count > 0) add(RemovalLine(count(count, one, many)))
    }
    line(
        sessions,
        "session will be deleted, archived ones included",
        "sessions will be deleted, archived ones included",
    )
    line(running, "running agent will be stopped", "running agents will be stopped")
    line(terminals, "open terminal will be closed", "open terminals will be closed")
    line(automations, "automation will be removed", "automations will be removed")
    line(variables, "saved variable will be deleted", "saved variables will be deleted")
    line(worktrees, "worktree will be removed", "worktrees will be removed")
    if (kept.count > 0) {
        val unlisted = kept.count - kept.listed.size
        add(
            RemovalLine(
                count(
                    kept.count,
                    "worktree will be kept on disk because it has unsaved work:",
                    "worktrees will be kept on disk because they have unsaved work:",
                ),
                kept.listed.map { it.folder } +
                    listOfNotNull(
                        "and %,d more".format(Locale.US, unlisted).takeIf { unlisted > 0 }
                    ),
            )
        )
    }
}

@Composable
internal fun RemoveProjectDialog(
    projects: MachineProjects,
    dialog: RemovalDialog,
    project: EntityData.Project,
    connection: Connected?,
) {
    val shown = dialog.shown
    AlertDialog(
        onDismissRequest = projects::closeRemoval,
        modifier = Modifier.testTag("remove-project-dialog"),
        title = { Text("Remove \"${project.name.marked()}\"?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                Text("The folder on disk is not changed: ${project.path.marked()}")
                RemovalReview(projects, dialog, connection)
                if (dialog.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        },
        confirmButton = {
            Action(
                "Remove folder",
                "remove-project-confirm",
                enabled = connection != null && shown != null && !dialog.busy,
                look = Look.DANGER,
            ) {
                connection?.let { projects.count(dialog, it, remove = true) }
            }
        },
        dismissButton = {
            Action(
                "Cancel",
                "remove-project-cancel",
                enabled = !dialog.removing,
                onClick = projects::closeRemoval,
            )
        },
    )
}

/** What the removal does on one computer, as far as it was counted. */
@Composable
private fun RemovalReview(
    projects: MachineProjects,
    dialog: RemovalDialog,
    connection: Connected?,
) {
    val shown = dialog.shown
    if (shown == null && dialog.busy) Text("Counting what it would remove…")
    shown?.lines()?.forEach { line ->
        Text(line.text)
        for (folder in line.folders) Text(
            folder.marked(),
            Modifier.padding(start = 16.dp),
            style = MaterialTheme.typography.bodySmall,
        )
    }
    if (dialog.changed) MessageLine("The counts changed. Review them before you remove the folder.")
    dialog.error?.let { MessageLine(it) }
    if (shown == null && dialog.error != null)
        Action("Try again", "removal-retry", enabled = connection != null) {
            connection?.let { projects.count(dialog, it) }
        }
}

/** Asks from which of its computers a project goes. None is chosen at first. */
@Composable
internal fun RemoveJoinedDialog(
    lead: MachineProjects,
    sheet: ProjectEditor,
    project: JoinedProject,
    machines: List<Machine>,
) {
    val places = machines.mapNotNull { machine ->
        val id = project.on(machine.entry.id)?.id ?: return@mapNotNull null
        machine.sessions?.projects?.let { Triple(machine, it, id) }
    }
    val asked =
        places
            .mapNotNull { (_, projects, id) ->
                projects.selection(sheet, id)?.let { projects to it }
            }
            .toMap()
    for ((projects, dialog) in sheet.removals) {
        if (asked[projects] !== dialog)
            SideEffect {
                sheet.removals.remove(projects, dialog)
                projects.discardRemoval(dialog)
            }
    }
    val removing = asked.values.any { it.inBatch }
    val counted = places.all { (machine, projects) ->
        val dialog = asked[projects] ?: return@all true
        dialog.shown != null &&
            !dialog.busy &&
            key(machine.entry.id) { machine.state() } is Connected
    }
    fun close() {
        if (!removing) sheet.closeRemovals()
    }
    AlertDialog(
        onDismissRequest = ::close,
        modifier = Modifier.testTag("remove-project-dialog"),
        title = { Text("Remove \"${project.name.marked()}\" from") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                for ((machine, projects, id) in places) key(machine.entry.id) {
                    val connection = machine.state() as? Connected
                    val dialog = asked[projects]
                    Row(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("remove-from-${machine.entry.id}")
                            .toggleable(
                                dialog != null,
                                connection != null && !removing,
                                Role.Checkbox,
                            ) {
                                if (it) projects.askRemoval(id, sheet) else projects.closeRemoval()
                            },
                        Arrangement.spacedBy(12.dp),
                        Alignment.CenterVertically,
                    ) {
                        Checkbox(dialog != null, null, enabled = connection != null && !removing)
                        Text(
                            if (connection != null) machine.name
                            else "${machine.name}, not connected"
                        )
                    }
                    if (dialog != null)
                        Column(
                            Modifier.padding(start = 36.dp),
                            Arrangement.spacedBy(8.dp),
                        ) {
                            RemovalReview(projects, dialog, connection)
                            if (dialog.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                        }
                }
                Text("The folders on disk are not changed.")
            }
        },
        confirmButton = {
            Action(
                "Remove folder",
                "remove-project-confirm",
                enabled = asked.isNotEmpty() && counted && !removing,
                look = Look.DANGER,
            ) {
                lead.removeWith(sheet, asked)
            }
        },
        dismissButton = {
            Action("Cancel", "remove-project-cancel", enabled = !removing, onClick = ::close)
        },
    )
}
