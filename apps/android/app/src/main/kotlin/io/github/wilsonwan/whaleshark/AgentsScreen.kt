package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal fun AgentState.status(): Status {
    val words =
        when (this) {
            AgentState.READY -> "Ready"
            AgentState.MISSING -> "Not installed"
            AgentState.OUTDATED -> "Needs an update"
            AgentState.SIGNED_OUT -> "Signed out"
            AgentState.UNKNOWN -> "Unknown"
        }
    return Status(
        words,
        if (this == AgentState.READY) ColorTokens.statusDone else ColorTokens.statusError,
    )
}

@Composable
internal fun AgentsScreen(
    machine: Machine,
    back: (() -> Unit)?,
    choose: @Composable () -> Unit = {},
) {
    val connection = machine.state() as? Connected
    val agents = machine.sessions?.agents
    val name = machine.name
    val sessions = machine.sessions
    val setups = sessions?.setups
    RetainedEffect(agents) {
        if (connection != null) agents?.refresh(connection)
        setups?.open()
        onRetire { setups?.leave() }
    }
    val setup = setups?.view
    if (setup != null) {
        key(setup) { AgentSetupScreen(sessions, setup, connection, name.marked()) }
        return
    }
    Column(Modifier.fillMaxSize().testTag("agents")) {
        Header("Agents", back)
        choose()
        if (connection == null || agents == null || setups == null) {
            Text("Connect to $name to see its agents.", Modifier.padding(16.dp))
            return@Column
        }
        when (val result = agents.current(connection)) {
            null -> CircularProgressIndicator(Modifier.testTag("agents-loading"))
            is SessionResult.Failure -> {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    MessageLine(result.message)
                }
                Action("Try again", "agents-retry") { agents.refresh(connection) }
            }
            is SessionResult.Success -> {
                Action("Refresh", "agents-refresh") { agents.refresh(connection) }
                val failure = setups.failure
                if (failure != null) Action("Try again", "setup-retry") { setups.refresh() }
                if (result.value.isEmpty()) Text("No agents on $name.")
                LazyColumn(Modifier.testTag("agent-list")) {
                    if (failure != null) item { MessageLine(failure) }
                    items(result.value) { agent -> AgentRow(agent, connection, setups) }
                }
            }
        }
    }
}

@Composable
private fun AgentRow(agent: Agent, connection: Connected, setups: AgentSetups) {
    val name = agent.displayName.marked()
    val status = agent.state.status()
    val version = agent.version?.oneLine()
    Column(Modifier.fillMaxWidth().padding(16.dp)) {
        Column(
            Modifier.testTag("agent-${agent.id}").clearAndSetSemantics {
                contentDescription = listOfNotNull(name, status.words, version).joinToString(", ")
            }
        ) {
            Text(name, style = MaterialTheme.typography.titleMedium)
            Text(status.words, color = LocalWhalesharkColors.current[status.color])
            if (version != null) Text(version)
        }
        agent.message?.let { Text(it.oneLine()) }
        SetupActions(agent, connection, setups)
    }
}
