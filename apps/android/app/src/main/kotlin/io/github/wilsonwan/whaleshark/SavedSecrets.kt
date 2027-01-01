package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

@Composable
internal fun SavedSecrets(
    machine: MachineSessions,
    connection: Connected?,
    project: String,
    data: EntityData.Project,
) {
    var open by remember(machine, project) { mutableStateOf(false) }
    Action("Saved secrets", "saved-secrets") { open = !open }
    if (!open) return
    if (connection == null) {
        Text("Connect to this computer to manage saved secrets.")
        return
    }
    val supported = MESSAGE_SECRETS in connection.features
    val scope = rememberCoroutineScope()
    var working by remember(connection, project) { mutableStateOf(false) }
    var failed by remember(connection, project) { mutableStateOf(false) }
    var retired by remember(connection, project) { mutableStateOf(emptyList<RetiredSecret>()) }
    fun refresh(change: SessionCall<Unit>? = null) {
        if (working || !supported) return
        working = true
        failed = false
        scope.launch {
            try {
                if (
                    change != null &&
                        machine.actions.write(connection) { send(change) } !is SessionResult.Success
                ) {
                    failed = true
                    return@launch
                }
                val result = machine.actions.write(connection) { send(retiredSecrets(project)) }
                if (result is SessionResult.Success) retired = result.value else failed = true
            } finally {
                working = false
            }
        }
    }
    LaunchedEffect(connection, project) { refresh() }
    if (!supported) Text("Update this computer to remove and restore saved secrets.")
    if (working) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (failed) {
        Text("Could not manage saved secrets. Refresh and try again.")
        Action("Refresh", "refresh-secrets") { refresh() }
    }
    if (data.secretVariables.isEmpty() && !working && !failed)
        Text("No saved secrets in this folder.")
    else if (data.secretVariables.isNotEmpty())
        Text("Remove a secret to withdraw it from future runs. You can restore it here.")
    for (name in data.secretVariables) {
        Action("Remove " + name, "remove-secret-" + name, enabled = supported && !working) {
            refresh(setProjectSecret(project, name, null))
        }
    }
    if (retired.isNotEmpty()) Text("Removed or replaced secrets")
    for ((index, item) in retired.withIndex()) {
        Action(
            "Restore " + item.name,
            "restore-secret-" + index,
            enabled = !working && item.name !in data.variables,
        ) {
            refresh(restoreSecret(project, item.id))
        }
    }
}
