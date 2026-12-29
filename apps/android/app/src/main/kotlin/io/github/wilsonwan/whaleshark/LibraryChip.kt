package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.LibraryThread
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay

private const val UNDO_MS = 8000L

/** The session that works on the thread [thread] of a project. */
internal fun DirectorySnapshot.threadSession(
    sessions: MachineSessions,
    project: String,
    thread: String,
): String? =
    missionThread(thread)?.takeIf { it.mission == project }?.session
        ?: sessions.missions.desk(project).detail?.parts?.find { it.id == thread }?.session

/** Opens the only file of a thread, or the list of them. */
@Composable
private fun FilesChip(host: LibraryHost, thread: LibraryThread, modifier: Modifier = Modifier) {
    val files = host.desk.shelf?.ofThreads?.get(thread.id) ?: return
    val words = filesCounted(files.size.toLong())
    val label = "$words of ${thread.title.oneLine().marked()}"
    Box(
        modifier
            .clip(CircleShape)
            .clickable(role = Role.Button) {
                if (files.size == 1) host.open(files.single().entry)
                else host.opening.thread = thread
            }
            .testTag("thread-files-${thread.id}")
            .clearAndSetSemantics { contentDescription = label }
            .heightIn(min = touchTarget),
        Alignment.Center,
    ) {
        val quiet = MaterialTheme.colorScheme.onSurfaceVariant
        Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surface,
            contentColor = quiet,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Row(
                Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                Arrangement.spacedBy(6.dp),
                Alignment.CenterVertically,
            ) {
                Icon(LineIcons.file, contentDescription = null, Modifier.size(16.dp))
                Text(words, maxLines = 1, style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}

/** The files of a thread below its row, in line with its title, which is [inset] from the left. */
@Composable
internal fun ThreadFiles(host: LibraryHost?, thread: MissionThread, inset: Dp) {
    if (host == null || thread.group == ThreadGroup.RESOLVED) return
    if (thread.group == ThreadGroup.ARCHIVED) return
    if (host.desk.shelf?.ofThreads?.containsKey(thread.id) != true) return
    val quiet = MaterialTheme.colorScheme.outlineVariant
    Row(missionSide.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Canvas(Modifier.size(inset, touchTarget)) {
            val across = signSize.toPx() / 2
            val middle = Offset(across, size.height / 2)
            val width = 1.5.dp.toPx()
            drawLine(quiet, Offset(across, 0f), middle, width, StrokeCap.Round)
            drawLine(
                quiet,
                middle,
                Offset(size.width - 4.dp.toPx(), middle.y),
                width,
                StrokeCap.Round,
            )
        }
        FilesChip(host, LibraryThread(thread.id, thread.title))
    }
}

/** The files of the thread that the session [id] works on, above its message box. */
@Composable
internal fun ConversationFiles(
    sessions: MachineSessions?,
    directory: DirectorySnapshot,
    id: String,
    row: SessionRow?,
    openSession: (String) -> Unit,
) {
    val of = row?.session?.mission ?: return
    val part = of.part ?: return
    val mission = directory.mission(of.id)
    val library = mission?.library
    if (sessions == null || library == null) return
    KeepLibrary(sessions, of.id, library.files > 0)
    val host =
        rememberLibraryHost(
            sessions,
            of.id,
            mission.session,
            mission.archivedAt != null,
            clock(60_000),
        ) { thread ->
            directory
                .threadSession(sessions, of.id, thread)
                ?.takeIf { it != id && directory.session(it) != null }
                ?.let { { openSession(it) } }
        }
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val asks = row.session.state == SessionState.NEEDS_YOU
    if (!typing && !asks) {
        val title =
            directory.missionThread(part)?.title
                ?: host.desk.shelf?.ofThreads?.get(part)?.first()?.entry?.thread?.title
                ?: row.title
        Box(Modifier.fillMaxWidth(), Alignment.Center) {
            FilesChip(host, LibraryThread(part, title))
        }
    }
    LibrarySheets(host)
}

/** What was just removed from the files of a project, with Undo. */
@Composable
internal fun LibraryUndoLine(sessions: MachineSessions) {
    if (sessions.library.sheets == 0) LibraryUndo(sessions)
}

@Composable
internal fun LibraryUndo(sessions: MachineSessions) {
    val library = sessions.library
    val gone = library.gone ?: return
    val shown =
        LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
            UNDO_MS,
            containsText = true,
            containsControls = true,
        ) ?: UNDO_MS
    LaunchedEffect(gone, shown) {
        delay(shown)
        if (library.gone === gone) library.gone = null
    }
    FloatingLine(Modifier.testTag("library-undo-line")) {
        SlimLine(
            gone.text.marked(),
            if (gone.failure == null) "Undo" else "Try again",
            "library-undo",
            LineIcons.trash,
            dismiss = { library.gone = null },
            announced = true,
            enabled = sessions.connection != null,
            above = 0.dp,
        ) {
            gone.desk.undo(gone)
        }
    }
}
