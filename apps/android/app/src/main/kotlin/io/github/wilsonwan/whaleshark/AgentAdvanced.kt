package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

@Composable
internal fun AgentAdvanced(sessions: MachineSessions, connection: Connected, agent: Agent) {
    val program = usualCommands[agent.id]?.takeIf { AGENT_LAUNCH in connection.features }
    val preferences = sessions.agentPreferences
    if (program == null && preferences.current == null) return
    key(sessions.machineId, agent.id) {
        var open by rememberSaveable { mutableStateOf(false) }
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            DetailsToggle("Advanced", "agent-advanced", open) { open = !open }
            if (open) {
                if (program != null) LaunchFields(sessions, connection, agent, program)
                if (preferences.current != null)
                    VariableSettings(
                        sessions,
                        connection,
                        preferences.of(agent.id).environment,
                        agent = agent,
                        locked = preferences.saving,
                    )
            }
        }
    }
}

@Composable
private fun LaunchFields(
    sessions: MachineSessions,
    connection: Connected,
    agent: Agent,
    program: String,
) {
    val scope = rememberCoroutineScope()
    var saved by remember(connection) { mutableStateOf<AgentLaunch?>(null) }
    var command by rememberSaveable { mutableStateOf<String?>(null) }
    var arguments by rememberSaveable { mutableStateOf<List<String>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val online = sessions.link.state.collectAsState().value === connection
    LaunchedEffect(connection) {
        when (val result = sessions.actions.write(connection) { send(getLaunch(agent.id)) }) {
            is SessionResult.Success -> saved = result.value
            is SessionResult.Failure -> problem = result.displayMessage()
            null -> problem = "Connect to read launch settings."
        }
    }
    val current = saved
    if (current == null) {
        problem?.let { MessageLine(it) } ?: Caption("Reading launch settings…")
        return
    }
    val text = command ?: current.command.orEmpty()
    val args = arguments ?: current.args
    val next = AgentLaunch(text.ifEmpty { null }, args)
    fun edit(value: String, rows: List<String>) {
        command = value
        arguments = ArrayList(rows)
        problem = null
    }
    fun cancel() {
        command = null
        arguments = null
        problem = null
    }
    OutlinedTextField(
        text,
        { edit(it, args) },
        Modifier.fillMaxWidth().testTag("launch-command"),
        enabled = !busy,
        label = { Text("Command") },
        placeholder = { Text(program) },
        singleLine = true,
    )
    Caption("Use a program name or an absolute path. Leave blank for automatic discovery.")
    Text("Arguments")
    args.forEachIndexed { index, arg ->
        OutlinedTextField(
            arg,
            { value -> edit(text, args.toMutableList().apply { set(index, value) }) },
            Modifier.fillMaxWidth().testTag("launch-argument-$index"),
            enabled = !busy,
            label = { Text("Argument ${index + 1}") },
            singleLine = true,
        )
        Action("Remove argument ${index + 1}", "launch-remove-$index", enabled = !busy) {
            edit(text, args.filterIndexed { at, _ -> at != index })
        }
    }
    Action("Add argument", "launch-add", enabled = !busy && args.size < 64) {
        edit(text, args + "")
    }
    Caption(
        "Saving lets ${sessions.name} run this program. Spaces and quotes are passed literally."
    )
    if (!next.valid)
        MessageLine(
            "Use a program name or a local absolute path. Each field allows 4096 characters without control characters."
        )
    problem?.let { MessageLine(it) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action(
            "Save",
            "launch-save",
            enabled = online && !busy && next.valid && next != current,
            look = Look.FILLED,
        ) {
            busy = true
            scope.launch {
                val result = sessions.actions.write(connection) { send(setLaunch(agent.id, next)) }
                busy = false
                when (result) {
                    is SessionResult.Success -> {
                        saved = result.value
                        cancel()
                        checkAgain(sessions, agent, connection)
                    }
                    is SessionResult.Failure -> problem = result.displayMessage()
                    null -> problem = "Connect to save launch settings."
                }
            }
        }
        Action("Cancel", "launch-cancel", enabled = !busy, onClick = ::cancel)
        Action("Reset to defaults", "launch-reset", enabled = !busy) { edit("", emptyList()) }
    }
}
