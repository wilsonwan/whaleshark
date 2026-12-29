package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.protocol.EntityData

/** How a message names a file or a folder. */
internal fun mention(path: String) = if (path.any { it.space() }) "@\"$path\" " else "@$path "

/** Names the folder at [path] where the caret is, parted from the words around it. */
internal fun MessageInput.nameFolder(path: String) {
    val at = value.selection
    val before = draft.text.take(at.min)
    val gap = if (before.lastOrNull()?.space() == false) " " else ""
    val head = before + gap + mention(path)
    change(
        TextFieldValue(
            head + draft.text.drop(at.max).removePrefix(" "),
            TextRange(head.length),
        )
    )
}

/** Chooses a folder on the computer for a message. It closes when the connection ends. */
@Composable
internal fun NameFolderSheet(
    input: MessageInput,
    start: String?,
    close: () -> Unit,
    choose: (String) -> Unit,
) {
    val connection = input.machine.connection
    LaunchedEffect(connection == null) { if (connection == null) close() }
    if (connection != null)
        FolderSheet("Name a folder", input.machine, connection, close, start = start) {
            close()
            choose(it)
        }
}

/**
 * The folder that the session [id] works in, or null for one that is not known or has no name. A
 * session without a worktree of its own can work in that of its parent.
 */
@Composable
internal fun workingFolder(id: String, sessions: MachineSessions): String? {
    val directory by sessions.link.directory.snapshot.collectAsState()
    fun session(id: String) = directory.session(id)?.data as? EntityData.Session
    var owner = id
    repeat(8) {
        val session = session(owner)
        val parent = session?.parent
        if (session?.worktree == null && parent != null && session(parent) != null) owner = parent
    }
    val project = session(owner)?.project?.let(directory::project)
    val folder =
        if (owner == id) LocalSessionFolder.current.path
        else folderOf(directory.session(owner)?.let(directory::sessionRow), sessions)
    return folder.takeUnless { project?.withoutFolder == true }
}
