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
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityKey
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
internal fun ConversationPane(machine: Machine, id: String, back: () -> Unit, files: () -> Unit) {
    val directory = machine.directory()
    val connected = machine.state() is MachineState.Connected
    ConversationDetails(
        directory,
        id,
        directory.machineName(machine.entry.name, connected),
        connected,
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
    back: () -> Unit,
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
    back: () -> Unit,
    sessions: MachineSessions?,
    files: (() -> Unit)?,
) {
    val row = directory.entities[EntityKey("session", id)]?.let(directory::sessionRow)
    Column(Modifier.fillMaxSize().testTag("conversation")) {
        Header(
            row?.title ?: "Session",
            {
                val input = sessions?.composer?.input
                if (input?.suggestions != null) input.dismiss() else back()
            },
            if (files != null && sessions != null) mapOf("Files" to files) else emptyMap(),
        )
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
                AgentLine(row.project, row.agentName(sessions?.agents))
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
                    if (directory.cursor != null) Text("This session is no longer on $machine.")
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
