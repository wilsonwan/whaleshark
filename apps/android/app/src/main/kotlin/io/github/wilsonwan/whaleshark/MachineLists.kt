package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay

@Composable
private fun clock(period: Long, now: () -> Long = System::currentTimeMillis): Long {
    val time by
        produceState(now(), period) {
            while (true) {
                value = now()
                delay(period)
            }
        }
    return time
}

@Composable private fun Machine.state() = connection?.state?.collectAsState()?.value

@Composable
private fun ConnectionStatus(state: MachineState?, stale: Boolean = false) {
    val status =
        state?.status(if (state is MachineState.Reconnecting) clock(1000) else 0)
            ?: Status("Needs you · local network permission", ColorTokens.statusApprBadgeFg)
    val words = status.words
    Text(
        if (stale) "Not up to date · $words" else words,
        color = LocalWhalesharkColors.current[status.color],
        style = MaterialTheme.typography.bodyMedium,
    )
    for (change in state?.warnings().orEmpty()) {
        Text(
            "Host key changed for ${change.address}\nStored: ${change.stored}\nOffered: ${change.offered}",
            color = MaterialTheme.colorScheme.error,
        )
    }
}

@Composable
internal fun MachinesList(
    machines: List<Machine>,
    selected: String?,
    open: (MachineEntry) -> Unit,
    connect: (MachineEntry) -> Unit,
    add: () -> Unit,
    key: () -> Unit,
) {
    Column(Modifier.fillMaxSize().testTag("machines")) {
        Header("Machines", menu = mapOf("Phone key" to key))
        if (machines.isEmpty()) {
            Column(
                Modifier.fillMaxSize().padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text("No machines yet. Add one to start.")
                Action("Add a machine", "add", onClick = add)
            }
        } else
            Box(Modifier.fillMaxSize()) {
                LazyColumn(contentPadding = PaddingValues(bottom = 92.dp)) {
                    items(machines, key = { it.entry.id }) { machine ->
                        val entry = machine.entry
                        val state = machine.state()
                        Surface(
                            color =
                                if (selected == entry.id)
                                    MaterialTheme.colorScheme.secondaryContainer
                                else MaterialTheme.colorScheme.surface
                        ) {
                            Column(
                                Modifier.fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("open-${entry.id}")
                                    .clickable { open(entry) }
                                    .padding(16.dp)
                            ) {
                                Text(
                                    entry.name,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.titleMedium,
                                )
                                Text(
                                    entry.addresses.first().toString(),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                ConnectionStatus(state)
                                if (state == null || state is MachineState.NeedsPerson)
                                    Action("Connect", "connect-${entry.id}") { connect(entry) }
                            }
                        }
                        HorizontalDivider()
                    }
                }
                FloatingActionButton(
                    onClick = add,
                    modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp).testTag("add"),
                ) {
                    Text("Add a machine", Modifier.padding(horizontal = 18.dp))
                }
            }
    }
}

private val emptyDirectory = DirectorySnapshot(null, emptyMap())

@Composable
internal fun MachinePane(
    machine: Machine,
    back: () -> Unit,
    connect: () -> Unit,
    settings: () -> Unit,
) {
    val directory =
        machine.connection?.directory?.snapshot?.collectAsState()?.value ?: emptyDirectory
    SessionPane(
        machine.entry.name,
        machine.state(),
        directory,
        back,
        connect,
        settings,
    )
}

@Composable
internal fun SessionPane(
    savedName: String,
    state: MachineState?,
    directory: DirectorySnapshot,
    back: () -> Unit,
    connect: () -> Unit,
    settings: () -> Unit,
    currentTime: () -> Long = System::currentTimeMillis,
) {
    val connected = state is MachineState.Connected
    val name =
        remember(directory, connected, savedName) {
            val server =
                if (connected)
                    directory.entities.values.firstNotNullOfOrNull {
                        (it.data as? EntityData.Machine)?.name
                    }
                else null
            server?.oneLine() ?: savedName
        }
    val rows = remember(directory) { directory.sessions() }
    val menu = buildMap {
        if (!connected) put("Connect", connect)
        put("Machine settings", settings)
    }
    Column(Modifier.fillMaxSize().testTag("machine")) {
        Header(name, back, menu)
        val now = clock(60000, currentTime)
        LazyColumn(Modifier.fillMaxWidth()) {
            item {
                Column(Modifier.padding(16.dp)) {
                    ConnectionStatus(state, !connected && directory.cursor != null)
                    if (state is MachineState.Incompatible) {
                        Text(
                            "The server on $name speaks protocol ${state.protocol}, and this app speaks protocol 1."
                        )
                        Text("Server version ${state.server.version.oneLine()}")
                    }
                    if (connected && rows.isEmpty()) Text("No sessions on $name yet.")
                }
            }
            items(rows, key = { it.id }) { row ->
                HorizontalDivider()
                Column(
                    Modifier.fillMaxWidth()
                        .padding(16.dp)
                        .testTag("session-${row.id}")
                        .clearAndSetSemantics { contentDescription = row.label }
                ) {
                    Text(
                        row.title,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        row.project,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val color = LocalWhalesharkColors.current[row.status.color]
                        if (
                            row.session.state == SessionState.WORKING ||
                                row.session.state == SessionState.NEEDS_YOU
                        ) {
                            if (!ValueAnimator.areAnimatorsEnabled())
                                CircularProgressIndicator(
                                    progress = { 0.75f },
                                    modifier = Modifier.size(16.dp),
                                    color = color,
                                    strokeWidth = 2.dp,
                                )
                            else
                                CircularProgressIndicator(
                                    Modifier.size(16.dp),
                                    color = color,
                                    strokeWidth = 2.dp,
                                )
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(row.status.words, Modifier.weight(1f), color = color)
                        Text(ago(row.at, now), style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }
    }
}
