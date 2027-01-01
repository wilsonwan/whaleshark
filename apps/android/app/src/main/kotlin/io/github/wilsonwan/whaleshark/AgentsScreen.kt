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
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATES
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATE_CHECKS
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.CUSTOM_ACP
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.text.DateFormat
import java.util.Date

/** The word for an agent that runs while the server cannot learn whether anyone is signed in. */
internal const val INSTALLED = "Installed"

/** Whether it runs and someone is known to be signed in to it. */
internal val Agent.isReady
    get() = state == AgentState.READY && !signInUnknown

internal fun Agent.status() =
    if (signInUnknown) Status(INSTALLED, ColorTokens.textMuted) else state.status()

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
        when (this) {
            AgentState.READY -> ColorTokens.statusDone
            AgentState.OUTDATED -> ColorTokens.statusApprBadgeFg
            else -> ColorTokens.textMuted
        },
    )
}

internal class AgentComputer(
    val machine: Machine,
    val sessions: MachineSessions,
    val connection: Connected,
    current: EntityData.Settings?,
) {
    val name = machine.name.marked()
    val setups = sessions.setups
    val settings = sessions.serverSettings
    val listed = sessions.agents.listed(connection)
    val result = sessions.agents.current(connection)
    val supportsUpdates = AGENT_UPDATES in connection.features
    val automatic = current?.updateAgents.takeIf { supportsUpdates }
    val checks = current?.checkAgentUpdates.takeIf { AGENT_UPDATE_CHECKS in connection.features }
    val preferences = sessions.agentPreferences
    val updates =
        if (supportsUpdates)
            setups.updates(listed.orEmpty().filterNot { preferences.removed(it.id) })
        else emptyList()
    val own = current?.onlyHere?.any { it in modelSettings } == true

    fun refresh() = sessions.agents.checkUpdates(connection)
}

internal class AgentCopy(val computer: AgentComputer, val agent: Agent) {
    val name
        get() = computer.name

    val sessions
        get() = computer.sessions

    val connection
        get() = computer.connection

    val setups
        get() = computer.setups

    val removed
        get() = computer.preferences.removed(agent.id)
}

private fun summary(copies: List<AgentCopy>): String {
    val groups = copies.groupBy {
        when {
            !it.agent.isInstalled() -> it.agent.status().words
            it.removed -> "Removed"
            it.computer.preferences.current.off(it.agent.id) -> "Turned off"
            it.agent.state == AgentState.OUTDATED -> "Update"
            else -> it.agent.status().words
        }
    }
    if (groups.keys == setOf("Ready"))
        return copies.singleOrNull()?.let { "Ready on ${it.name}" }
            ?: "Ready on ${copies.size} computers"
    return groups
        .filterKeys { it != "Ready" }
        .entries
        .joinToString(" · ") { (state, group) ->
            "$state on ${group.singleOrNull()?.name ?: group.size}"
        }
}

@Composable
internal fun AgentsScreen(machines: List<Machine>, back: (() -> Unit)?, first: String?) {
    var opened by rememberSaveable { mutableStateOf(first) }
    val pageState = rememberSaveableStateHolder()
    fun open(id: String) {
        pageState.removeState(id)
        opened = id
    }
    val online = mutableListOf<AgentComputer>()
    val away = mutableListOf<Machine>()
    for (machine in machines) key(machine.entry.id) {
        val connection = machine.state() as? Connected
        val sessions = machine.sessions
        val current = machine.directory().settings()
        RetainedEffect(sessions) {
            if (connection != null) sessions?.agents?.openPage(connection)
            sessions?.setups?.open()
            onRetire { sessions?.setups?.leave() }
        }
        if (connection != null && sessions != null)
            online.add(AgentComputer(machine, sessions, connection, current))
        else away.add(machine)
    }
    val several = online.size > 1
    val supportedAcp = online.filter { CUSTOM_ACP in it.connection.features }
    var adding by rememberSaveable { mutableStateOf(false) }
    if (adding) {
        AddAgent(supportedAcp, machines, ::open) { adding = false }
        return
    }
    for (machine in machines) {
        val sessions = machine.sessions ?: continue
        val setup = sessions.setups.view ?: continue
        key(setup) {
            AgentSetupScreen(
                sessions,
                setup,
                sessions.connection,
                machine.name.marked(),
                machines.size > 1,
            )
        }
        return
    }
    val rows =
        online
            .flatMap { computer ->
                computer.listed.orEmpty().map { AgentCopy(computer, it) }
            }
            .groupBy { it.agent.id }
    val copies = opened?.let { rows[it] }
    if (copies != null) {
        val main = copies.maxBy {
            (if (it.agent.models) 2 else 0) + (if (it.agent.isReady) 1 else 0)
        }
        pageState.SaveableStateProvider(main.agent.id) {
            AgentPage(
                main.sessions,
                main.agent,
                main.connection,
                copies.takeIf { several }.orEmpty(),
                online,
            ) {
                opened = null
            }
        }
        return
    }
    Page(
        "Agents",
        back,
        Modifier.testTag("agents"),
        actions =
            listOfNotNull(
                HeaderAction(LineIcons.refreshCw, "Refresh", "agents-refresh") {
                        online.forEach { it.refresh() }
                    }
                    .takeIf { online.any { it.result is SessionResult.Success } }
            ),
    ) {
        for (machine in away) {
            val changes = machine.sessions?.acp ?: continue
            if (changes.interruptedDownload)
                Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                    AcpNotice(changes, if (machines.size > 1) "${machine.name.marked()} · " else "")
                }
        }
        if (machines.size == 1 && online.isEmpty()) {
            Text("Connect to ${machines.single().name} to see its agents.", Modifier.padding(16.dp))
            return@Page
        }
        val single = online.singleOrNull()
        val failure = single?.result as? SessionResult.Failure
        if (single != null && failure != null && machines.size == 1) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                MessageLine(failure.message)
            }
            Action("Try again", "agents-retry") { single.refresh() }
            return@Page
        }
        LazyColumn(
            Modifier.testTag("agent-list"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            if (supportedAcp.isNotEmpty())
                item {
                    Action("Add agent", "add-agent", Modifier.padding(horizontal = 16.dp)) {
                        adding = true
                    }
                }
            for (c in supportedAcp) if (c.sessions.acp.message != null)
                item {
                    Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                        AcpNotice(c.sessions.acp, if (several) "${c.name} · " else "")
                    }
                }
            for (machine in away) item {
                val settings = machine.sessions?.serverSettings
                val pending = settings?.pendingUpdates ?: settings?.pendingChecks
                Caption(
                    when {
                        pending != null ->
                            "${machine.name.marked()} will get the change when connected while the app is open."
                        machine.sessions == null -> "${machine.name.marked()} was left out."
                        else -> "${machine.name.marked()} is not connected."
                    },
                    Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                )
            }
            for (c in online) {
                val on = if (several) " on ${c.name}" else ""
                val prefix = if (several) "${c.name} · " else ""
                if (c.result is SessionResult.Failure)
                    item {
                        MessageLine(prefix + c.result.message)
                        Action("Try again$on", "agents-retry") { c.refresh() }
                    }
                else if (c.listed == null)
                    item {
                        Text("Loading$on…", Modifier.padding(16.dp).testTag("agents-loading"))
                    }
                else if (c.listed.isEmpty())
                    item { Text(if (several) "No agents on ${c.name}." else "No agents.") }
                c.setups.failure?.let { error ->
                    item {
                        Action("Try again$on", "setup-retry") { c.setups.refresh() }
                        MessageLine(prefix + error)
                    }
                }
                c.settings.failure?.let { error -> item { MessageLine(prefix + error) } }
                if (several && c.automatic == null)
                    item {
                        Caption(
                            "${c.name} was left out of automatic updates.",
                            Modifier.padding(horizontal = 20.dp),
                        )
                    }
            }
            val checking = online.filter { it.checks != null }
            if (checking.isNotEmpty()) {
                item {
                    val on = checking.count { it.checks == true }
                    SwitchRow(
                        "Check for agent updates",
                        "check-agent-updates",
                        on == checking.size,
                        "On for $on of ${checking.size}".takeIf { on in 1 until checking.size },
                        enabled = checking.none { it.settings.saving },
                    ) { wanted ->
                        for (c in checking) {
                            c.settings.pendingChecks = null
                            if (c.checks != wanted)
                                c.settings.save(SettingsChange(checkAgentUpdates = wanted))
                        }
                        for (machine in away) machine.sessions?.serverSettings?.pendingChecks =
                            wanted
                    }
                    Caption(
                        "Turning checks off can delay new models and pauses automatic updates.",
                        Modifier.padding(horizontal = 20.dp),
                    )
                }
                for (c in online) item { ReleaseStatus(c, several) }
            }
            val supported = online.filter { it.automatic != null }
            if (supported.isNotEmpty())
                item {
                    val on = supported.count { it.automatic == true }
                    SwitchRow(
                        "Update agents by itself while nothing is running",
                        "update-agents",
                        on == supported.size,
                        "On for $on of ${supported.size}".takeIf { on in 1 until supported.size },
                        enabled = supported.none { it.settings.saving },
                    ) { wanted ->
                        for (c in supported) {
                            c.settings.pendingUpdates = null
                            if (c.automatic != wanted)
                                c.settings.save(SettingsChange(updateAgents = wanted))
                        }
                        for (machine in away) machine.sessions?.serverSettings?.pendingUpdates =
                            wanted
                    }
                }
            if (online.any { it.updates.isNotEmpty() })
                item {
                    Action(
                        "Update all",
                        "agents-update-all",
                        Modifier.padding(horizontal = 16.dp),
                    ) {
                        for (c in online) if (c.updates.isNotEmpty())
                            c.setups.updateAll(c.connection, c.updates)
                    }
                }
            val (removed, present) = rows.values.partition { it.isRemoved() }
            items(present, key = { it.first().agent.id }) { group ->
                val copy = group.first()
                val agent = copy.agent
                if (several) CombinedAgent(group) { open(agent.id) }
                else
                    AgentRow(
                        agent,
                        copy.connection,
                        copy.sessions,
                        copy.sessions.agentPreferences.current.off(agent.id),
                    ) {
                        open(agent.id)
                    }
            }
            if (removed.isNotEmpty()) {
                item(key = "removed:") { Group("Removed") }
                items(removed, key = { "removed:${it.first().agent.id}" }) { group ->
                    RemovedAgent(group, several) { open(group.first().agent.id) }
                }
            }
        }
    }
}

@Composable
private fun ReleaseStatus(computer: AgentComputer, several: Boolean) {
    val list = computer.sessions.agents
    val checking = list.checking === computer.connection
    val releases = computer.listed.orEmpty().mapNotNull { it.release }
    val last = releases.maxOfOrNull { it.checkedAt }
    val failed =
        list.unavailable === computer.connection || releases.any { it.latestVersion == null }
    val prefix = if (several) "${computer.name} · " else ""
    val status =
        when {
            computer.checks == null -> "Update the server to check for agent updates."
            !computer.checks -> "Update checks are off."
            checking -> "Checking for updates…"
            else ->
                listOfNotNull(
                        last?.let {
                            "Last checked " + DateFormat.getDateTimeInstance().format(Date(it))
                        },
                        "Update information unavailable.".takeIf { failed },
                        "No updates checked yet.".takeIf { last == null && !failed },
                    )
                    .joinToString(" · ")
        }
    Column(Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) {
        Caption(prefix + status)
        if (computer.checks != null)
            Action(
                if (several) "Check again on ${computer.name}" else "Check again",
                "agents-check-updates",
                enabled = computer.checks && !checking,
            ) {
                computer.refresh()
            }
    }
}

@Composable
private fun CombinedAgent(copies: List<AgentCopy>, open: () -> Unit) {
    val agent = copies.shownAgent()
    Row(
        Modifier.fillMaxWidth()
            .clickable(role = Role.Button, onClick = open)
            .testTag("agent-${agent.id}")
            .padding(horizontal = 20.dp, vertical = 12.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        AgentIcon(agent.id, size = 24.dp)
        Column(Modifier.weight(1f)) {
            Text(agent.displayName.marked(), fontWeight = FontWeight.Medium)
            Text(
                summary(copies),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            )
            for (copy in copies) {
                if (copy.agent.optionalUpdate)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Caption("${copy.name} · ${copy.agent.version.orEmpty().oneLine()} ")
                        UpdateArrow()
                    }
                val progress =
                    copy.setups.busyWords(copy.agent)
                        ?: copy.setups.installFailure(copy.agent)?.let {
                            it.reason ?: "Install failed"
                        }
                if (progress != null) Caption("${copy.name} · $progress")
            }
        }
        Icon(LineIcons.chevronRight, null)
    }
}

@Composable
private fun AgentRow(
    agent: Agent,
    connection: Connected,
    sessions: MachineSessions,
    off: Boolean,
    open: () -> Unit,
) {
    val setups = sessions.setups
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 9.dp),
        Arrangement.spacedBy(13.dp),
    ) {
        Box(Modifier.padding(top = 3.dp).size(34.dp), contentAlignment = Alignment.Center) {
            AgentIcon(agent.id, size = 24.dp)
        }
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Row(
                Modifier,
                Arrangement.spacedBy(8.dp),
                Alignment.CenterVertically,
            ) {
                AgentFacts(agent, setups, Modifier.weight(1f), open)
                AgentAction(sessions, agent, connection)
            }
            if (off)
                Text(
                    "Turned off",
                    Modifier.testTag("agent-off-${agent.id}"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            AgentNote(setups, agent)
        }
    }
}

@Composable
private fun AgentFacts(
    agent: Agent,
    setups: AgentSetups,
    modifier: Modifier,
    open: () -> Unit,
) {
    val name = agent.displayName.marked()
    val said =
        listOfNotNull(
            name,
            setups.words(agent),
            agent.version?.oneLine(),
            "Update available".takeIf { agent.optionalUpdate },
        )
    Column(
        modifier
            .heightIn(min = touchTarget)
            .clickable(onClickLabel = "Open", role = Role.Button, onClick = open)
            .testTag("agent-${agent.id}")
            .clearAndSetSemantics {
                contentDescription = said.joinToString(", ")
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
        AgentStatus(agent, setups)
    }
}

@Composable
internal fun UpdateAll(setups: AgentSetups, connection: Connected, updates: List<Agent>) {
    if (AGENT_UPDATES in connection.features && updates.size >= 2)
        Action("Update all", "agents-update-all", Modifier.padding(horizontal = 16.dp)) {
            setups.updateAll(connection, updates)
        }
}
