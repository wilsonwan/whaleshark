package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal class IdentityChange(private val machine: MachineSessions) {
    var busy by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)

    var saved by mutableStateOf(false)
        private set

    fun reset() {
        failure = null
        saved = false
    }

    fun save(connection: Connected, name: String, icon: String?) {
        if (busy) return
        busy = true
        reset()
        machine.scope.launch {
            try {
                val result = machine.actions.write(connection) { identify(name, icon) }
                if (result is SessionResult.Success) saved = true
                else
                    failure =
                        (result as? SessionResult.Failure)?.displayMessage()
                            ?: "Not connected to ${machine.name}."
            } finally {
                busy = false
            }
        }
    }
}

private fun blocked(name: String, state: MachineState?, machine: EntityData.Machine?): String? {
    val outdated =
        state is MachineState.Incompatible ||
            state is MachineState.NotInstalled && state.reason != NotInstalledReason.Missing ||
            state is Connected && machine != null && machine.hostName == null
    return when {
        outdated -> "The server on $name is too old to change its name and icon."
        state !is Connected || machine == null -> "Connect to change its name and icon."
        else -> null
    }
}

private fun problem(name: String) =
    when {
        name.any(Char::isISOControl) -> "Use no control characters."
        displayName(name) == null ->
            "Use at most ${ProtocolLimits.MAX_DISPLAY_NAME_LENGTH} characters."
        else -> null
    }

@Composable
internal fun IdentitySheet(machine: Machine, dismiss: () -> Unit) {
    val sessions = machine.sessions
    val change = sessions?.identity
    val close = {
        change?.reset()
        dismiss()
    }
    LaunchedEffect(change?.saved) { if (change?.saved == true) close() }
    val directory = machine.directory()
    val state = machine.state()
    val reported = directory.machine
    val blocked = blocked(machine.name, state, reported)
    val settings =
        directory.entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings
    var typed by rememberSaveable(machine.entry.id) { mutableStateOf<String?>(null) }
    var picked by rememberSaveable(machine.entry.id) { mutableStateOf<String?>(null) }
    val name = typed ?: settings?.displayName.orEmpty()
    val problem = problem(name)
    Sheet("Name and icon of ${machine.name}", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(
                "Shown on every device that connects to it. The host name does not change.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (blocked != null) {
                MessageLine(blocked)
                UpdateHere({ it.entry.id == machine.entry.id })
            } else {
                val message = problem ?: change?.failure
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "Name",
                        Modifier.clearAndSetSemantics {},
                        style = MaterialTheme.typography.titleSmall,
                    )
                    OutlinedTextField(
                        name,
                        {
                            typed = it.take(MAX_RENAME_INPUT)
                            change?.failure = null
                        },
                        Modifier.fillMaxWidth().testTag("identity-name").semantics {
                            contentDescription = "Name"
                        },
                        placeholder = reported?.hostName?.let { { Text(it.oneLine()) } },
                        singleLine = true,
                        isError = message != null,
                        supportingText = message?.let { { Text(it) } },
                    )
                }
                IconField(
                    picked ?: reported?.icon.orEmpty(),
                    MachineIcon.known(reported?.detectedIcon) ?: MachineIcon.SERVER,
                ) {
                    picked = it
                    change?.failure = null
                }
            }
        }
        if (blocked == null)
            Button(
                onClick = { if (state is Connected) change?.save(state, name, picked) },
                enabled = problem == null && change?.busy == false,
                modifier =
                    Modifier.padding(horizontal = 24.dp, vertical = 12.dp)
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("identity-save"),
            ) {
                Text("Save")
            }
    }
}
