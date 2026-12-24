package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.validFilePath
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** The folder a conversation is about. Its [path] is null while it is not known. */
@Immutable
internal class SessionFolder(val path: String?, val open: ((FilePlace) -> Unit)? = null) {
    fun shown(path: String) = pathInside(path, this.path)

    /** The place in the folder that [address] names, or null when no page can show it. */
    fun place(address: String): FilePlace? {
        if (open == null) return null
        val place = filePlace(address) ?: return null
        return place.copy(path = shown(place.path)).takeIf { validFilePath(it.path) }
    }
}

internal val LocalSessionFolder = compositionLocalOf { SessionFolder(null) }

/** The session's worktree once the server told it, or its project's folder. */
@Composable
internal fun folderOf(row: SessionRow?, sessions: MachineSessions?): String? {
    if (row?.session?.worktree == null || sessions == null) return row?.folder
    val connection = sessions.link.state.collectAsState().value as? Connected
    val known = sessions.worktreeFolders[row.id]
    LaunchedEffect(sessions, row.id, connection, known == null) {
        if (known != null || connection == null) return@LaunchedEffect
        val read = sessions.actions.worktreeFolder(connection, row.id)
        if (read is SessionResult.Success) sessions.worktreeFolders[row.id] = read.value
    }
    return known
}
