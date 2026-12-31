package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ComputerProcess
import io.github.wilsonwan.whaleshark.protocol.ComputerProcesses
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.TimeSource
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private data class StopChoice(val row: ComputerProcess, val force: Boolean) {
    val label = if (force) "Force stop" else "Interrupt"
}

private fun Long?.amount() =
    when {
        this == null -> "—"
        this < 1000 -> "$this B"
        this < 1000000 -> "${this / 1000} KB"
        else -> inSize(this)
    }

private fun disk(value: Long?, old: Long?, elapsed: Long): String {
    val rate =
        if (old != null && value != null && value >= old && elapsed in 1..2500)
            ((value - old) * 1000 / elapsed).amount() + "/s"
        else "—"
    return "${value.amount()} · $rate"
}

@Composable
internal fun ProcessList(
    machine: Machine,
    connection: Connected,
    selected: String?,
    openSession: (String) -> Unit,
    clear: () -> Unit,
) {
    val sessions = machine.sessions ?: return
    val scope = rememberCoroutineScope()
    var sample by remember { mutableStateOf<ComputerProcesses?>(null) }
    var previous by remember { mutableStateOf<ComputerProcesses?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var choice by remember { mutableStateOf<StopChoice?>(null) }
    var busy by remember { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(sessions, connection, revision) {
        val job = scope.launch {
            var last: ComputerProcesses? = null
            while (true) {
                val started = TimeSource.Monotonic.markNow()
                val reply = sessions.actions.readProcesses(connection)
                ensureActive()
                when (reply) {
                    is SessionResult.Failure -> {
                        error = reply.message
                        sample = null
                        choice = null
                        break
                    }
                    is SessionResult.Success -> {
                        error = null
                        previous = last
                        last = reply.value
                        sample = last
                    }
                }
                delay((1000 - started.elapsedNow().inWholeMilliseconds).coerceAtLeast(1))
            }
        }
        onPauseOrDispose {
            job.cancel()
            choice = null
        }
    }
    val target = remember { BringIntoViewRequester() }
    LaunchedEffect(selected) {
        if (selected != null) target.bringIntoView()
    }
    Text(
        "Processes",
        Modifier.bringIntoViewRequester(target),
        style = MaterialTheme.typography.titleSmall,
    )
    message?.let { Text(it) }
    error?.let {
        Text(it)
        Action("Retry", "retry-processes") { revision++ }
    }
    val current = sample ?: return
    val directory = machine.directory()
    fun title(id: String?): String {
        if (id == null) return "Whaleshark"
        val session = directory.session(id)?.data as? EntityData.Session
        return session?.shownTitle(id) ?: id
    }
    if (selected != null) TextButton(onClick = clear) { Text("Show all processes") }
    val groups =
        current.processes
            .filter { selected == null || it.session == selected }
            .groupBy { it.session }
            .entries
            .sortedByDescending { entry -> entry.value.sumOf { it.processor ?: 0L } }
    if (groups.isEmpty()) Text("No running processes.")
    val before = previous?.processes?.associateBy { it.id }
    val elapsed = current.sampledAt - (previous?.sampledAt ?: current.sampledAt)
    for ((session, rows) in groups) {
        key(session) {
            if (session == null) Text(title(null))
            else TextButton(onClick = { openSession(session) }) { Text(title(session)) }
            for (row in rows.sortedByDescending { it.processor }) {
                key(row.id) {
                    ProgramRow(row, before?.get(row.id), elapsed, busy) { choice = it }
                }
            }
        }
    }
    Text("Windows supports viewing processes only. Stopping a program requires Linux.")
    val request = choice ?: return
    val row = request.row
    val session = row.session ?: return
    val token = row.stopToken ?: return
    if (current.processes.none { it.id == row.id && it.stopToken == token }) return
    val cancel = remember { FocusRequester() }
    AlertDialog(
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn),
        onDismissRequest = { choice = null },
        title = { Text("${request.label} ${row.name}?") },
        text = {
            Text(
                "${row.name} (PID ${row.pid}) · ${title(session)} · ${machine.name}\n\n" +
                    "Interrupt asks the program to finish. Force stop ends it immediately " +
                    "and can lose unfinished work."
            )
        },
        dismissButton = {
            Action("Cancel", "cancel-process", Modifier.focusRequester(cancel)) { choice = null }
            LaunchedEffect(cancel) { cancel.requestFocus() }
        },
        confirmButton = {
            Action(request.label, "confirm-process", enabled = !busy, look = Look.DANGER) {
                if (busy) return@Action
                busy = true
                choice = null
                message = "Stopping ${row.name}…"
                scope.launch {
                    val action = if (request.force) "force" else "interrupt"
                    val reply = sessions.actions.stopProcess(connection, session, token, action)
                    ensureActive()
                    message =
                        when (reply) {
                            is SessionResult.Success -> "${row.name} stopped."
                            is SessionResult.Failure -> reply.message
                        }
                    busy = false
                    revision++
                }
            }
        },
    )
}

@Composable
private fun ProgramRow(
    row: ComputerProcess,
    before: ComputerProcess?,
    elapsed: Long,
    busy: Boolean,
    choose: (StopChoice) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth()
            .testTag("process-${row.id}")
            .clickable { expanded = !expanded }
            .padding(vertical = 12.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        Text(row.name, Modifier.weight(1f))
        Text(row.processor?.let { "$it%" } ?: "—")
        Text(row.bytes.amount())
        Text(if (expanded) "▴" else "▾")
    }
    if (!expanded) return
    Text("PID ${row.pid} · ${row.kind}")
    Text("Read ${disk(row.readBytes, before?.readBytes, elapsed)}")
    Text("Written ${disk(row.writtenBytes, before?.writtenBytes, elapsed)}")
    if (row.session == null || row.stopToken == null) return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action("Interrupt", "interrupt-${row.id}", enabled = !busy) {
            choose(StopChoice(row, false))
        }
        Action("Force stop", "force-${row.id}", enabled = !busy) {
            choose(StopChoice(row, true))
        }
    }
}
