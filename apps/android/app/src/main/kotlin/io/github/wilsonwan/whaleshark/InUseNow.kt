package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private fun ComputerUse.warning() =
    when {
        lowDisk && lowMemory -> "Disk and memory almost full"
        lowDisk -> "Disk almost full"
        lowMemory -> "Memory almost full"
        else -> null
    }

@Composable
internal fun UseWarning(machine: Machine) {
    val (connection, warning) = machine.sessions?.useWarning ?: return
    if (machine.state() === connection && warning != null)
        Text(
            warning,
            color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
            style = MaterialTheme.typography.bodySmall,
        )
}

@Composable
internal fun InUseNow(machine: Machine, openSession: (String) -> Unit) {
    val sessions = machine.sessions ?: return
    val connection = machine.state() as? Connected ?: return
    key(sessions, connection) {
        val processes = COMPUTER_PROCESSES in connection.features
        var selected by remember { mutableStateOf<String?>(null) }
        if (COMPUTER_USE in connection.features)
            Summary(machine, connection, openSession, processes) { selected = it }
        if (processes) {
            ProcessList(machine, connection, selected, openSession) { selected = null }
        }
    }
}

@Composable
private fun Summary(
    machine: Machine,
    connection: Connected,
    openSession: (String) -> Unit,
    processes: Boolean,
    show: (String) -> Unit,
) {
    val sessions = machine.sessions ?: return
    var reading by remember(sessions, connection) { mutableStateOf<ComputerUse?>(null) }
    val scope = rememberCoroutineScope()
    LifecycleResumeEffect(sessions, connection) {
        val job = scope.launch {
            while (true) {
                val reply = sessions.actions.readComputerUse(connection)
                val use = (reply as? SessionResult.Success)?.value
                reading = use
                sessions.useWarning = connection to use?.warning()
                delay(2000)
            }
        }
        onPauseOrDispose { job.cancel() }
    }
    val use = reading ?: return
    if (use.processor == null && use.memory == null && use.disk == null && use.sessions.isEmpty())
        return
    Text("In use now", Modifier.padding(top = 8.dp), style = MaterialTheme.typography.titleSmall)
    UseWarning(machine)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.bodySmall
    for ((label, value) in
        listOf("Processor" to use.processor, "Memory" to use.memory, "Disk" to use.disk)) {
        if (value == null) continue
        Row {
            Text(label, Modifier.weight(1f), style = style)
            Text("$value%", style = style)
        }
        LinearProgressIndicator(
            progress = { value / 100f },
            modifier = Modifier.fillMaxWidth().height(4.dp),
            color = muted,
            drawStopIndicator = {},
        )
    }
    if (use.sessions.isEmpty() && use.other == ResourceShare(null, null)) return
    val shares = use.sessions.map { it.second } + use.other
    val processor = shares.any { it.processor != null }
    val memory = shares.any { it.bytes != null }
    @Composable
    fun line(label: String, share: ResourceShare?, modifier: Modifier = Modifier) {
        Row(modifier.fillMaxWidth().padding(vertical = 5.dp), Arrangement.spacedBy(12.dp)) {
            Text(
                label,
                Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = style,
            )
            if (processor)
                Text(
                    if (share == null) "Processor" else share.processor?.let { "$it%" }.orEmpty(),
                    Modifier.width(68.dp),
                    color = muted,
                    style = style,
                    textAlign = androidx.compose.ui.text.style.TextAlign.End,
                )
            if (memory)
                Text(
                    if (share == null) "Memory" else share.bytes?.let { inSize(it) }.orEmpty(),
                    Modifier.width(64.dp),
                    color = muted,
                    style = style,
                    textAlign = androidx.compose.ui.text.style.TextAlign.End,
                )
        }
    }
    line("Session", null)
    val directory = machine.directory()
    for ((id, share) in use.sessions) {
        val session = directory.session(id)?.data as? EntityData.Session
        line(
            session?.shownTitle(id) ?: "Open session",
            share,
            Modifier.clickable { openSession(id) },
        )
        if (processes) TextButton(onClick = { show(id) }) { Text("View processes") }
    }
    if (use.other != ResourceShare(null, null)) line("Everything else", use.other)
}
