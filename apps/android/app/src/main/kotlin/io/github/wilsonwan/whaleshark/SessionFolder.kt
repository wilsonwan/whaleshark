package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.text.AnnotatedString
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.validFilePath
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** The folder a conversation is about. Its [path] is null while it is not known. */
@Immutable
internal class SessionFolder(
    val path: String?,
    val newFiles: (() -> NamedFiles)? = null,
    val open: ((FilePlace) -> Unit)? = null,
    /** Opens a file of a thread over the chat of its project. */
    val openOf: ((ThreadFilePlace) -> Unit)? = null,
    val openPdf: ((PdfUpload) -> Unit)? = null,
) {
    fun shown(path: String) = pathInside(path, this.path)

    /**
     * The place in the folder that a [word], or the address of a link, names. It is null when no
     * page can show it. Only a link counts while the server has not said that there is such a file.
     */
    fun place(word: String, link: Boolean, files: NamedFiles?): FilePlace? {
        if (open == null) return null
        val place = named(word, link) ?: return null
        val known = files?.of(place.path)
        if (known != null) return known.path?.let { place.copy(path = it) }
        return if (link) place.copy(path = shown(place.path)).takeIf { validFilePath(it.path) }
        else null
    }

    fun names(words: List<AnnotatedString.Range<String>>) = words.mapNotNull {
        named(it.item, it.tag == FILE)?.path
    }

    private fun named(word: String, link: Boolean) =
        if (link) filePlace(word) else namedPlace(word, alone = true)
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
