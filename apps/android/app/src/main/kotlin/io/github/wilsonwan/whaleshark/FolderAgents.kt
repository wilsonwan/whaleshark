package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.FOLDER_AGENTS
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun ChooseFolderAgents(sessions: MachineSessions, project: String, agent: String?) {
    val doors = LocalProjectDoors.current ?: return
    Chip("Choose folder agents", "choose-folder-agents") {
        doors.project(sessions.machineId, project)
        sessions.projects.editor?.focusAgent = agent ?: "*"
    }
}

@Composable
internal fun FolderAgents(place: StartPlace, sheet: ProjectEditor) {
    if (FOLDER_AGENTS !in place.connection.features) return
    val sessions = place.sessions
    val agents = sessions.agents
    LaunchedEffect(place.connection) { agents.refresh(place.connection) }
    Group(
        "Agents in this folder",
        "These switches apply only to this folder on this computer. Installation, sign-in and other agent settings stay with the computer.",
    )
    when (val read = agents.current(place.connection)) {
        null -> LinearProgressIndicator(Modifier.fillMaxWidth())
        is SessionResult.Failure -> {
            MessageLine(read.message)
            Action("Try again", "retry-folder-agents") { agents.refresh(place.connection) }
        }
        is SessionResult.Success -> {
            val listed = read.value.filterNot { sessions.agentPreferences.removed(it.id) }
            val focus = sheet.focusAgent?.takeIf { place.projects.editor === sheet }
            val wanted = listed.find { it.id == focus } ?: listed.firstOrNull()
            for (agent in listed) key(agent.id) {
                FolderAgentRow(place, agent, sheet, focus != null && agent == wanted)
            }
        }
    }
}

@Composable
private fun FolderAgentRow(
    place: StartPlace,
    agent: Agent,
    sheet: ProjectEditor,
    focus: Boolean,
) {
    val (id, data) = place.project
    val own = data.agentOverrides[agent.id]
    val enabled = !place.projects.busy("$id/${agent.id}")
    val name = agent.displayName.oneLine()
    val mark = "$id-${agent.id}"
    val position = remember { BringIntoViewRequester() }
    var error by remember { mutableStateOf<String?>(null) }
    fun save(value: Boolean?) {
        error = null
        place.projects.setAgentOverride(id, agent.id, value) { error = it }
    }
    LaunchedEffect(focus) {
        if (focus) {
            withFrameNanos {}
            position.bringIntoView()
            sheet.focusAgent = null
        }
    }
    Column(Modifier.bringIntoViewRequester(position)) {
        Row(Modifier.padding(start = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            AgentIcon(agent.id, size = 24.dp)
            SwitchRow(
                name,
                "folder-agent-$mark",
                own ?: !place.sessions.agentPreferences.current.off(agent.id),
                detail =
                    agent.status().words +
                        if (own == null) " · Uses computer setting" else " · Set here",
                enabled = enabled,
            ) {
                save(it)
            }
        }
        if (own != null)
            Action(
                "Use computer setting",
                "reset-folder-agent-$mark",
                Modifier.padding(horizontal = 20.dp).semantics {
                    contentDescription = "Use computer setting for $name"
                },
                enabled = enabled,
            ) {
                save(null)
            }
        error?.let { MessageLine(it) }
    }
}
