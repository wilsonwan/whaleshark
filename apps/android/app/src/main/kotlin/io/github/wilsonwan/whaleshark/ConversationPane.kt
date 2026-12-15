package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

internal fun String.modeName() =
    when (this) {
        "ask" -> "Ask for everything"
        "accept-edits" -> "Accept edits"
        "auto" -> "Auto"
        "full-access" -> "Full access"
        else -> oneLine()
    }

@Composable
internal fun ConversationPane(
    machine: Machine,
    id: String,
    back: (() -> Unit)?,
    files: () -> Unit,
) {
    ConversationDetails(
        machine.directory(),
        id,
        machine.name,
        machine.state() is MachineState.Connected,
        back,
        machine.sessions,
        files,
    )
}

@Composable
internal fun ConversationDetails(
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    back: (() -> Unit)?,
    sessions: MachineSessions? = null,
    files: (() -> Unit)? = null,
) {
    val holder = rememberSaveableStateHolder()
    val viewer = sessions?.page
    if (viewer != null && viewer.store.session == id) {
        BackHandler { sessions.closePage() }
        PageScreen(sessions, viewer)
        return
    }
    holder.SaveableStateProvider(id) {
        ConversationBody(directory, id, machine, connected, back, sessions, files)
    }
}

@Composable
private fun ConversationBody(
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    back: (() -> Unit)?,
    sessions: MachineSessions?,
    files: (() -> Unit)?,
) {
    val row = directory.session(id)?.let(directory::sessionRow)
    Column(Modifier.fillMaxSize().testTag("conversation")) {
        Header(
            row?.title ?: "Session",
            back?.let {
                {
                    val input = sessions?.composer?.input
                    if (input?.suggestions != null) input.dismiss() else it()
                }
            },
            if (files != null && sessions != null) mapOf("Files" to files) else emptyMap(),
        )
        if (row?.session?.archivedAt != null && sessions != null) {
            val connection = sessions.link.state.collectAsState().value as? MachineState.Connected
            val epoch = directory.cursor?.epoch
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text("Archived", Modifier.padding(horizontal = 16.dp))
                Action(
                    "Unarchive",
                    "unarchive",
                    connected && connection != null && !sessions.rowActions.busy(id),
                ) {
                    if (connection != null && epoch != null)
                        sessions.rowActions.choose(
                            RowTarget(sessions, connection, epoch, row, Section.ARCHIVED),
                            RowAction.UNARCHIVE,
                        )
                }
            }
            RowFailure(sessions.rowActions)
        }
        Column(
            Modifier.heightIn(max = 96.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            if (row != null) {
                row.session.hold?.let {
                    val time =
                        android.text.format.DateFormat.getTimeFormat(LocalContext.current)
                            .format(java.util.Date(it.until))
                    Revealed("${row.background} until $time")
                }
                Text(
                    "${row.project} · ${row.agentName(sessions?.agents)}",
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(row.status.words, color = LocalWhalesharkColors.current[row.status.color])
            }
            if (!connected) Text("Not up to date")
        }
        BoxWithConstraints(Modifier.weight(1f)) {
            val controls =
                sessions?.composer?.takeIf { it.id == id && it.epoch == directory.cursor?.epoch }
            val connection =
                (sessions?.link?.state?.collectAsState()?.value as? MachineState.Connected)
                    ?.takeIf { connected }
            val paneHeight = maxHeight
            Column {
                ConversationHistory(row, directory, id, machine, connected, sessions)
                if (row != null && controls != null)
                    key(controls) {
                        val session = row.session
                        if (session.state == SessionState.NEEDS_YOU) {
                            val request = controls.request?.takeIf { it.summary == session.request }
                            if (session.request == null || request != null)
                                key(request) {
                                    if (request != null && request.summary.kind == "secret")
                                        SecretSheet(
                                            request,
                                            connection,
                                            row.agentName(sessions.agents),
                                            row.project,
                                            machine,
                                        )
                                    RequestPanel(
                                        request,
                                        connection,
                                        Modifier.heightIn(max = paneHeight * 0.45f),
                                    )
                                }
                        }
                        Composer(
                            controls,
                            session,
                            machine,
                            connection,
                            Modifier.heightIn(max = paneHeight * 0.4f),
                        )
                    }
            }
        }
    }
}

@Composable
private fun ColumnScope.ConversationHistory(
    row: SessionRow?,
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    sessions: MachineSessions?,
) {
    val store = sessions?.timeline?.collectAsState()?.value?.takeIf { it.session == id }
    BoxWithConstraints(Modifier.weight(1f)) {
        val limit = if (store != null) maxHeight * 0.4f else maxHeight
        Column {
            Column(
                Modifier.heightIn(max = limit).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (row == null) {
                    val archives = sessions?.archives
                    when {
                        archives?.missing == id -> Text("This session is no longer on $machine.")
                        archives?.lookupFailure != null -> {
                            Text(archives.lookupFailure.orEmpty())
                            Action(
                                "Try again",
                                "retry-session",
                                connected,
                                onClick = archives::retryLookup,
                            )
                        }
                        connected -> Text("Loading session…")
                    }
                } else {
                    val session = row.session
                    row.folder?.let {
                        Text("Folder", style = MaterialTheme.typography.labelMedium)
                        Folder(it)
                    }
                    val date =
                        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM)
                            .withZone(ZoneId.systemDefault())
                    Text("Created: ${date.format(Instant.ofEpochMilli(session.created))}")
                    Text(
                        "Last activity: ${date.format(Instant.ofEpochMilli(session.lastActivity))}"
                    )
                    session.mode?.let { Text("Permission mode: ${it.modeName()}") }
                }
            }
            if (row != null && sessions != null) {
                if (store != null)
                    key(store) {
                        Conversation(
                            store,
                            row.session,
                            row.agentName(sessions.agents),
                            connected,
                            directory.cursor?.epoch,
                            { sessions.openPage(store, it.page, it.title) },
                            sessions,
                        ) {
                            sessions.reopen(store)
                        }
                    }
                else if (connected) LoadingPage()
            }
        }
    }
}
