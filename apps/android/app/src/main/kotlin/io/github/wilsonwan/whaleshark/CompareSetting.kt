package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch

internal class ComparedComputer<T : Any>(
    val name: String,
    val value: T?,
    val detail: String? = null,
    val saving: Boolean = false,
    val save: suspend (T) -> String?,
) {
    constructor(name: String, reason: String) : this(name, null, reason, save = { reason })
}

private const val APPLY = "Use this on all connected computers"

private fun Modifier.space(action: () -> Unit) = onPreviewKeyEvent {
    if (it.key != Key.Spacebar) false
    else {
        if (it.type == KeyEventType.KeyUp) action()
        true
    }
}

@Composable
internal fun <T : Any> CompareSetting(
    name: String,
    tag: String,
    computers: List<ComparedComputer<T>>,
    detail: String? = null,
    show: (T) -> String,
) {
    val groups = computers.groupBy { it.value }
    val values = groups.keys.filterNotNull()
    val summary =
        when (values.size) {
            0 -> "Unavailable"
            1 -> show(values.single())
            else -> "Values differ"
        }
    var open by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var report by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    val pending = computers.any { it.saving }
    val status = if (saving || (open && pending)) "Saving…" else report

    fun apply(value: T) {
        if (saving || pending) return
        saving = true
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                report =
                    computers
                        .filter { it.value != value }
                        .map { computer ->
                            async(start = CoroutineStart.UNDISPATCHED) {
                                val reason =
                                    if (computer.value == null) "Skipped (${computer.detail})"
                                    else computer.save(value)
                                reason?.let { "${computer.name} · $it" }
                            }
                        }
                        .awaitAll()
                        .filterNotNull()
                        .joinToString("\n")
            } finally {
                saving = false
            }
        }
    }

    Box(Modifier.focusRequester(focus).space { open = true }) {
        NavRow(name, tag, detail, summary, detailLines = Int.MAX_VALUE) { open = true }
    }
    if (!open) {
        if (status.isNotEmpty()) Caption(status, Modifier.padding(horizontal = 20.dp))
        return
    }
    val dismiss = {
        open = false
        focus.requestFocus()
        Unit
    }
    Sheet(name, dismiss) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(16.dp).onPreviewKeyEvent {
                if (it.key != Key.Escape) false
                else {
                    if (it.type == KeyEventType.KeyUp) dismiss()
                    true
                }
            }
        ) {
            if (status.isNotEmpty()) Caption(status)
            for (value in values) {
                val label = show(value)
                Text(
                    label,
                    Modifier.padding(top = 8.dp),
                    style = MaterialTheme.typography.titleMedium,
                )
                for (computer in groups.getValue(value)) Text(
                    listOfNotNull(computer.name, computer.detail).joinToString(" · ")
                )
                if (values.size > 1)
                    Action(
                        APPLY,
                        "$tag-$value",
                        Modifier.semantics { contentDescription = "$APPLY · $label" }
                            .space { apply(value) },
                        enabled = !saving && !pending,
                    ) {
                        apply(value)
                    }
            }
            groups[null]?.let { away ->
                Text(
                    "Unavailable",
                    Modifier.padding(top = 8.dp),
                    style = MaterialTheme.typography.titleMedium,
                )
                for (computer in away) Text("${computer.name} · ${computer.detail}")
            }
            Action("Done", "$tag-done", onClick = dismiss)
        }
    }
}

@Composable
internal fun ComparePower(machines: List<Machine>, targets: SettingsTargets) {
    val computers: List<ComparedComputer<Boolean>> = machines.map { machine ->
        val target = targets.targets.find { it.machine.entry.id == machine.entry.id }
        val connection = machine.sessions?.connection
        val value = target?.settings?.keepAwake
        when {
            connection == null -> ComparedComputer<Boolean>(machine.name, "Not connected")
            target == null || value == null -> ComparedComputer(machine.name, "Server too old")
            else ->
                ComparedComputer(machine.name, value) { wanted ->
                    val sessions = target.sessions
                    val result =
                        sessions.actions.write(connection) {
                            if (sessions.serverSettings.current?.keepAwake != value) null
                            else changeSettings(SettingsChange(keepAwake = wanted))
                        }
                    when (result) {
                        null -> "Skipped because the connection or setting changed"
                        is SessionResult.Success -> null
                        is SessionResult.Failure ->
                            when {
                                result.replyLost -> "Save unconfirmed"
                                result.code == null -> "Skipped · ${result.message}"
                                else -> "Refused · ${result.message}"
                            }
                    }
                }
        }
    }
    CompareSetting(
        "Keep awake while an agent works",
        "compare-power",
        computers,
        "Closing the lid or a low battery still puts the computer to sleep",
        ::onOff,
    )
}
