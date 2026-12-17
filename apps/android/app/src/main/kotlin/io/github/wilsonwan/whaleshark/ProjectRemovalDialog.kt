package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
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
                Text("The project folder on disk is not changed: ${project.path.marked()}")
                if (shown == null && dialog.busy) Text("Counting what it would remove…")
                shown?.lines()?.forEach { line ->
                    Text(line.text)
                    for (folder in line.folders) Text(
                        folder.marked(),
                        Modifier.padding(start = 16.dp),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (dialog.changed)
                    MessageLine("The counts changed. Review them before you remove the project.")
                dialog.error?.let { MessageLine(it) }
                if (shown == null && dialog.error != null)
                    Action("Try again", "removal-retry", enabled = connection != null) {
                        connection?.let { projects.count(dialog, it) }
                    }
                if (dialog.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        },
        confirmButton = {
            Action(
                "Remove project",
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
