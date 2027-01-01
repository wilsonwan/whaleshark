package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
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

private class VariableEdit(val original: EnvironmentVariable?) {
    var name by mutableStateOf(original?.name.orEmpty())
    var input by mutableStateOf(TextFieldState(original?.value.orEmpty()))
    var secret by mutableStateOf(original?.value == null)

    fun clearSecret() {
        input.clearText()
        input = TextFieldState()
    }

    fun error(rows: List<EnvironmentVariable>): String? {
        val value = input.text.toString()
        return when {
            original != null && original !in rows -> "This variable changed. Open it again."
            !validEnvName(name) ->
                "Use up to 128 letters, digits or underscores. Start with a letter or underscore."
            rows.any { it.name == name && it.name != original?.name } -> "$name is already set."
            original == null && rows.size >= MAX_PROJECT_VARIABLES -> "All 32 names are in use."
            secret && value.codePointCount(0, value.length) < 4 ->
                "A secret value needs at least four characters."
            secret && !validSecretValue(value) -> "A secret value is one line of up to 16 KiB."
            !secret && !validPlainValue(value) -> "A value is one line of up to 4096 characters."
            else -> null
        }
    }
}

@Composable
internal fun FolderVariables(place: StartPlace, several: Boolean) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        DetailsToggle(
            if (several) "Variables on ${place.machine.name}" else "Variables",
            "folder-variables-${place.project.id}",
            expanded,
        ) {
            expanded = !expanded
        }
        if (expanded)
            VariableSettings(
                place.sessions,
                place.connection,
                place.project.data.env,
                project = place.project.id,
                locked = place.projects.busy(place.project.id),
            )
    }
}

@Composable
internal fun VariableSettings(
    sessions: MachineSessions,
    connection: Connected,
    rows: List<EnvironmentVariable>,
    locked: Boolean,
    agent: Agent? = null,
    project: String? = null,
) {
    val scope = rememberCoroutineScope()
    var editor by remember { mutableStateOf<VariableEdit?>(null) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val enabled = !locked && !busy && sessions.link.state.collectAsState().value === connection

    suspend fun write(call: SessionCall<Unit>): Boolean {
        val result = sessions.actions.write(connection) { send(call) }
        return when (result) {
            is SessionResult.Success -> true
            is SessionResult.Failure -> {
                problem = result.displayMessage()
                false
            }
            null -> {
                problem = "Connect to save variables."
                false
            }
        }
    }

    suspend fun saveRows(next: List<EnvironmentVariable>, names: List<String>): Boolean {
        if (agent == null)
            return write(
                setProjectVariables(
                    checkNotNull(project),
                    next,
                    names.takeIf { CHANGED_VARIABLES in connection.features },
                )
            )
        val all = sessions.agentPreferences.current ?: return false
        val preference = (all[agent.id] ?: AgentPreference()).withVariables(next)
        val updated = if (preference.empty) all - agent.id else all + (agent.id to preference)
        val changed =
            if (CHANGED_SETTINGS in connection.features)
                mapOf("agentPreferences" to names.map { "${agent.id}/env/$it" })
            else null
        return try {
            write(changeSettings(SettingsChange(agentPreferences = updated, changed = changed)))
        } catch (_: IllegalArgumentException) {
            problem = "These preferences exceed the computer’s settings limit."
            false
        }
    }

    suspend fun secret(name: String, value: String?, replace: String? = null) =
        write(
            if (agent != null) setAgentSecret(agent.id, name, value, replace)
            else setProjectSecret(checkNotNull(project), name, value, replace = replace)
        )

    fun submit(change: suspend () -> Boolean) {
        if (!enabled || busy) return
        busy = true
        problem = null
        scope.launch {
            try {
                if (change()) {
                    editor = null
                    if (agent != null) checkAgain(sessions, agent, connection)
                }
            } finally {
                busy = false
            }
        }
    }

    val folder =
        when (agent?.id) {
            "codex" -> "CODEX_HOME"
            "claudecode" -> "CLAUDE_CONFIG_DIR"
            else -> null
        }
    if (folder != null) {
        val current = rows.find { it.name == folder }
        if (current != null && current.value == null)
            Caption("Settings folder is managed by the saved secret $folder.")
        else
            key(current) {
                var path by remember { mutableStateOf(current?.value.orEmpty()) }
                val valid = localAbsolutePath(path) && validPlainValue(path)
                OutlinedTextField(
                    path,
                    { path = it },
                    Modifier.fillMaxWidth().testTag("settings-folder"),
                    label = { Text("Settings folder") },
                    placeholder = { Text("Default") },
                    singleLine = true,
                    enabled = enabled,
                )
                Caption("$folder holds settings, sign-in and sessions.")
                if (path.isNotEmpty() && !valid)
                    MessageLine("Enter an absolute local path of up to 4096 characters.")
                val kept = rows.filterNot { it.name == folder }
                Action(
                    "Save folder",
                    "folder-save",
                    enabled = enabled && valid && kept.size < MAX_PROJECT_VARIABLES,
                ) {
                    val row = current?.copy(value = path) ?: EnvironmentVariable(folder, path)
                    submit { saveRows(kept + row, listOf(folder)) }
                }
                Action(
                    "Use default folder",
                    "folder-default",
                    enabled = enabled && current != null,
                ) {
                    submit { saveRows(kept, listOf(folder)) }
                }
            }
    }
    Text("Environment variables", style = MaterialTheme.typography.titleMedium)
    Caption(
        "Folder values override agent values, which override inherited values. Put proxy addresses here. Store credentials as secret values, never in arguments."
    )
    problem?.let { MessageLine(it) }
    for (row in rows) key(row.name) {
        Text(row.name)
        Text(row.value ?: "Saved")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Action(
                if (row.value == null) "Replace" else "Edit",
                "variable-edit-${row.name}",
                enabled = enabled && editor == null,
            ) {
                editor = VariableEdit(row)
            }
            Action("Remove", "variable-remove-${row.name}", enabled = enabled && editor == null) {
                submit {
                    if (row.value == null) secret(row.name, null)
                    else saveRows(rows - row, listOf(row.name))
                }
            }
        }
    }
    val draft = editor
    if (draft == null)
        Action(
            "Add variable",
            "variable-add",
            enabled = enabled && rows.size < MAX_PROJECT_VARIABLES,
        ) {
            editor = VariableEdit(null)
        }
    else
        VariableFields(
            draft,
            rows,
            enabled,
            {
                editor = null
                problem = null
            },
        ) {
            val original = draft.original
            val name = draft.name
            val old = original?.name?.takeIf { it != name }
            val value = draft.input.text.toString()
            val kept = rows.filterNot { it.name == original?.name }
            val isSecret = draft.secret
            if (isSecret) draft.clearSecret()
            submit {
                if (isSecret) {
                    val replace = old?.takeIf { REPLACE_VARIABLE in connection.features }
                    if (!secret(name, value, replace)) false
                    else if (old != null && replace == null)
                        saveRows(kept + EnvironmentVariable(name, null), listOf(old))
                    else true
                } else {
                    val row =
                        original?.copy(name = name, value = value)
                            ?: EnvironmentVariable(name, value)
                    val taken = saveRows(kept + row, listOfNotNull(old, name))
                    if (taken && original != null && original.value == null) secret(name, null)
                    taken
                }
            }
        }
}

@Composable
private fun VariableFields(
    draft: VariableEdit,
    rows: List<EnvironmentVariable>,
    enabled: Boolean,
    cancel: () -> Unit,
    save: () -> Unit,
) {
    val error = draft.error(rows)
    OutlinedTextField(
        draft.name,
        { draft.name = it },
        Modifier.fillMaxWidth().testTag("variable-name"),
        label = { Text("Name") },
        enabled = enabled && (draft.original == null || draft.original.value != null),
        singleLine = true,
    )
    val modifier = Modifier.testTag("variable-value")
    if (draft.secret) PasswordField(draft.input, "Secret value", modifier, enabled = enabled)
    else
        OutlinedTextField(
            state = draft.input,
            modifier = modifier.fillMaxWidth(),
            label = { Text("Value") },
            lineLimits = TextFieldLineLimits.SingleLine,
            enabled = enabled,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
        )
    SwitchRow("Secret", "variable-secret", draft.secret, enabled = enabled, side = 0.dp) {
        if (draft.secret) draft.clearSecret()
        draft.secret = it
    }
    if (error != null && draft.name.isNotEmpty()) MessageLine(error)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action("Save", "variable-save", enabled = enabled && error == null, onClick = save)
        Action("Cancel", "variable-cancel", enabled = enabled, onClick = cancel)
    }
}
