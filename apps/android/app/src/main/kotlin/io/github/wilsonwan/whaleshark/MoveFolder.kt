package io.github.wilsonwan.whaleshark

import android.widget.Toast
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.SESSION_FOLDER_MOVE
import io.github.wilsonwan.whaleshark.protocol.moveToFolder
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

internal val EntityData.Session.ownsFolderChoice
    get() =
        archivedAt == null &&
            parent == null &&
            startedBy == null &&
            schedule == null &&
            mission == null

internal val EntityData.Session.folderWait
    get() =
        if (
            running ||
                hold != null ||
                unconfirmedCommands ||
                hasRunningSubagents ||
                runningBackground.isNotEmpty()
        )
            "Wait for the agent to finish or stop it first."
        else null

private class FolderMoveChoice(val id: String, val name: String, val path: String)

@Composable
internal fun ColumnScope.MoveFolder(target: RowTarget?, enabled: Boolean, dismiss: () -> Unit) {
    if (target == null || SESSION_FOLDER_MOVE !in target.connection.features) {
        Rows { Text("The computer is unavailable. Reconnect and try again.") }
        return
    }
    val machine = target.machine
    val id = target.row.id
    val project = rememberSaveable(id) { target.row.session.project }
    val directory = machine.link.directory.snapshot.collectAsState().value
    val session = directory.session(id)?.data as? EntityData.Session
    val current = directory.project(project)
    val here = if (current?.withoutFolder == true) NO_FOLDER else project
    val folders = directory.orderedFolders(target.connection)
    val choices = buildList {
        if (current != null && here != NO_FOLDER)
            add(FolderMoveChoice(project, current.name, current.path))
        val path = if (here == NO_FOLDER) current?.path.orEmpty() else "New empty private folder"
        add(FolderMoveChoice(NO_FOLDER, "No folder", path))
        for ((key, data) in folders) {
            if (key == project || data.archived || data.withoutFolder || data.folderMissing == true)
                continue
            add(FolderMoveChoice(key, data.name, data.path))
        }
    }
    var query by rememberSaveable(id) { mutableStateOf("") }
    var failure by remember { mutableStateOf<String?>(null) }
    val busy = id in machine.folderMoves
    val problem =
        if (session == null || session.project != project || !session.ownsFolderChoice)
            "This session changed. Close and try again."
        else session.folderWait
    val host = LocalFloatingPlace.current?.announcements
    val context = LocalContext.current
    fun choose(choice: FolderMoveChoice) {
        if (!enabled || problem != null || choice.id == here || id in machine.folderMoves) return
        machine.folderMoves[id] = Unit
        failure = null
        machine.scope.launch {
            val result =
                try {
                    machine.actions.changeProject(
                        target.connection,
                        moveToFolder(id, project, choice.id),
                    ) {
                        val live = target.directory()?.session(id)?.data as? EntityData.Session
                        live != null &&
                            live.project == project &&
                            live.ownsFolderChoice &&
                            live.folderWait == null
                    }
                } finally {
                    machine.folderMoves.remove(id)
                }
            when (result) {
                is SessionResult.Success -> {
                    dismiss()
                    val message = "Moved to ${choice.name}."
                    if (host != null) host.showSnackbar(message)
                    else Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
                }
                is SessionResult.Failure -> failure = result.message
                null -> failure = "This session changed. Close and try again."
            }
        }
    }
    val matches = choices.filter {
        "${it.name} ${machine.name} ${it.path}".contains(query.trim(), ignoreCase = true)
    }
    val margin = Modifier.padding(horizontal = sheetMargin)
    if (busy) {
        Text("Moving conversation…", margin)
    } else {
        (failure ?: problem)?.let { Text(it, margin, color = MaterialTheme.colorScheme.error) }
    }
    Rows {
        Text("Only the conversation moves. Files stay where they are.")
        if (target.row.session.worktree != null)
            Text("The old worktree, its branch and any uncommitted changes stay where they are.")
        OutlinedTextField(
            query,
            { query = it },
            Modifier.fillMaxWidth().testTag("move-folder-search"),
            label = { Text("Search folders") },
            singleLine = true,
        )
        if (matches.isEmpty()) {
            Text("No matching folders")
        } else {
            SheetGroup {
                for (choice in matches) {
                    val selected = choice.id == here
                    MenuRow(
                        choice.name,
                        LineIcons.folder,
                        "move-folder-${choice.id}",
                        enabled && !busy && problem == null && !selected,
                        aside = if (selected) ({ Aside("Current") }) else null,
                        detail = "${machine.name} · ${choice.path}",
                    ) {
                        choose(choice)
                    }
                }
            }
        }
    }
}
