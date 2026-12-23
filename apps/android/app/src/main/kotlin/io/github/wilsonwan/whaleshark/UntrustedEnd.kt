package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

/** What trusting a project's folder means, in the words of the server's question. */
internal const val TRUST_WHY =
    "Trusting this folder lets an agent that starts here run the folder's own agent settings, hooks and MCP servers."

@Composable
internal fun projectOf(machine: MachineSessions, project: String): EntityData.Project? {
    val directory by machine.link.directory.snapshot.collectAsState()
    return directory.entities[EntityKey("project", project)]?.data as? EntityData.Project
}

@Composable
private fun connectionOf(machine: MachineSessions, connected: Boolean): Connected? {
    val state by machine.link.state.collectAsState()
    return (state as? Connected)?.takeIf { connected }
}

/** What to do about a turn that failed because its [project] is not trusted. */
@Composable
internal fun UntrustedActions(
    machine: MachineSessions,
    project: String,
    session: String,
    message: ItemContent.User,
    connected: Boolean,
) {
    val data = projectOf(machine, project) ?: return
    val connection = connectionOf(machine, connected)
    val controls = machine.composer?.takeIf { it.id == session }
    val trusted = data.trust == ProjectTrust.TRUSTED
    Column(Modifier.padding(vertical = 4.dp), Arrangement.spacedBy(8.dp)) {
        if (!trusted) {
            Wrapped(data.path)
            Explained(TRUST_WHY)
        }
        Action(
            if (trusted) "Send again" else "Trust and send again",
            if (trusted) "send-again" else "trust-send-again",
            enabled = connection != null && controls?.busy(Operation.AGAIN) == false,
            look = Look.FILLED,
        ) {
            if (connection != null)
                if (trusted) controls?.sendAgain(connection, message)
                else controls?.trustAndSendAgain(connection, project, message)
        }
    }
}

/** Lets the person trust the [project] after all, where the [record] tells that they did not. */
@Composable
internal fun TrustLater(
    machine: MachineSessions,
    project: String,
    record: ItemContent.Request,
    connected: Boolean,
) {
    val details = record.details as? RequestDetails.Trust ?: return
    if (record.outcome != RequestOutcome.ANSWERED || record.trusted == true) return
    val data = projectOf(machine, project) ?: return
    if (data.trust == ProjectTrust.TRUSTED) return Explained("This project is trusted now.")
    val connection = connectionOf(machine, connected)
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    if (data.path != details.folder) Wrapped(data.path)
    Explained(details.why ?: TRUST_WHY)
    failure?.let { MessageLine(it) }
    Action("Trust", "trust-later", enabled = connection != null && !busy, look = Look.FILLED) {
        if (connection == null) return@Action
        busy = true
        failure = null
        machine.scope.launch {
            val result =
                machine.actions.write(connection) { setTrust(project, ProjectTrust.TRUSTED) }
            failure =
                when (result) {
                    is SessionResult.Success -> null
                    is SessionResult.Failure -> result.displayMessage()
                    null -> "Not connected to ${machine.name}."
                }
            busy = false
        }
    }
}
