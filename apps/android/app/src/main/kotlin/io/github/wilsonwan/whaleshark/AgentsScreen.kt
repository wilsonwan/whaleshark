package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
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
    first: String? = null,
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
    val result = connection?.let { agents?.current(it) }
    var opened by rememberSaveable { mutableStateOf(first) }
    val listed = (result as? SessionResult.Success)?.value
    val lastListed = remember(connection) { LastList() }
    if (listed != null) lastListed.agents = listed
    val page = (listed ?: lastListed.agents.takeIf { result == null })?.find { it.id == opened }
    if (page != null && sessions != null && connection != null) {
        AgentPage(sessions, page, connection) { opened = null }
        return
    }
    Page(
        "Agents",
        back,
        Modifier.testTag("agents"),
        actions =
            listOfNotNull(
                HeaderAction(LineIcons.refreshCw, "Refresh", "agents-refresh") {
                        connection?.let { agents?.refresh(it) }
                    }
                    .takeIf { result is SessionResult.Success }
            ),
    ) {
        choose()
        if (connection == null || agents == null || setups == null) {
            Text("Connect to $name to see its agents.", Modifier.padding(16.dp))
            return@Page
        }
        when (result) {
            null -> Text("Loading…", Modifier.padding(16.dp).testTag("agents-loading"))
            is SessionResult.Failure -> {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    MessageLine(result.message)
                }
                Action("Try again", "agents-retry") { agents.refresh(connection) }
            }
            is SessionResult.Success -> {
                val failure = setups.failure
                if (failure != null) Action("Try again", "setup-retry") { setups.refresh() }
                if (result.value.isEmpty()) Text("No agents on $name.")
                LazyColumn(
                    Modifier.testTag("agent-list"),
                    contentPadding = PaddingValues(vertical = 8.dp),
                ) {
                    if (failure != null) item { MessageLine(failure) }
                    items(result.value, key = { it.id }) { agent ->
                        AgentRow(
                            agent,
                            connection,
                            setups,
                            sessions.agentPreferences.current.off(agent.id),
                        ) {
                            opened = agent.id
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AgentRow(
    agent: Agent,
    connection: Connected,
    setups: AgentSetups,
    off: Boolean,
    open: () -> Unit,
) {
    val name = agent.displayName.marked()
    val status = agent.state.status()
    val version = agent.version?.oneLine()
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 9.dp),
        Arrangement.spacedBy(13.dp),
    ) {
        Box(Modifier.padding(top = 3.dp).size(34.dp), contentAlignment = Alignment.Center) {
            AgentIcon(agent.id, size = 24.dp)
        }
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            AgentFacts(agent, name, status, version, open)
            if (off)
                Text(
                    "Turned off",
                    Modifier.testTag("agent-off-${agent.id}"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            agent.message?.let {
                Text(
                    it.oneLine(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            SetupActions(agent, connection, setups)
        }
    }
}

@Composable
private fun AgentFacts(
    agent: Agent,
    name: String,
    status: Status,
    version: String?,
    open: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth()
            .heightIn(min = touchTarget)
            .clickable(onClickLabel = "Open", role = Role.Button, onClick = open)
            .testTag("agent-${agent.id}")
            .clearAndSetSemantics {
                contentDescription = listOfNotNull(name, status.words, version).joinToString(", ")
                role = Role.Button
                onClick("Open") {
                    open()
                    true
                }
            }
    ) {
        Text(
            name,
            fontWeight = FontWeight.Medium,
            style = MaterialTheme.typography.bodyLarge,
        )
        Row(Modifier, Arrangement.spacedBy(8.dp)) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                Text(status.words, color = LocalWhalesharkColors.current[status.color])
                if (version != null) Text(version, color = colors.onSurfaceVariant)
            }
        }
    }
}

/** The agents last read, kept so that an open agent page stays while the list is read again. */
private class LastList {
    var agents: List<Agent>? = null
}
