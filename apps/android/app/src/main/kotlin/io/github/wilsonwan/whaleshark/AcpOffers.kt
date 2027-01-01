package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal class AcpControls(
    val machine: MachineSessions,
    val connection: Connected,
    val agent: String,
    val target: FileTarget?,
    val draft: Map<String, String>,
    val choose: (Map<String, String>) -> Unit,
)

internal fun acpControlsFor(
    machine: MachineSessions,
    agent: Agent?,
    connection: Connected?,
    target: FileTarget?,
    draft: Map<String, String> = emptyMap(),
    choose: (Map<String, String>) -> Unit,
): AcpControls? {
    if (agent?.acp == null || connection == null || ACP_OFFERS !in connection.features) return null
    return AcpControls(machine, connection, agent.id, target, draft, choose)
}

@Composable
internal fun AcpOptionPage(controls: AcpControls, choices: AgentChoices) {
    val model = choices.choice.model
    val agent = controls.agent
    val target = controls.target
    val connection = controls.connection
    var attempt by remember { mutableIntStateOf(0) }
    var read by
        remember(connection, agent, target, model) {
            mutableStateOf<SessionResult<AcpOffers>?>(null)
        }
    LaunchedEffect(connection, agent, target, model, choices.busy, attempt) {
        if (!choices.busy)
            read =
                controls.machine.actions.setup(connection, acpOffers(agent, target, model)) { true }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(12.dp)) {
        choices.failure?.let { Text(it) }
        when (val result = read) {
            null -> Text("Loading options…")
            is SessionResult.Failure -> {
                Text(result.message)
                Action("Try again", "retry-acp-options") { attempt++ }
            }
            is SessionResult.Success -> {
                if (result.value.options.isEmpty()) {
                    Text("No other options")
                    if (target is FileTarget.Session || controls.draft.isNotEmpty())
                        Action(
                            "Forget unavailable choices",
                            "acp-forget",
                            enabled = !choices.busy,
                        ) {
                            controls.choose(emptyMap())
                        }
                }
                for (option in result.value.options) {
                    Text(option.name, style = MaterialTheme.typography.titleMedium)
                    option.description?.let { Text(it) }
                    val current =
                        controls.draft[option.id]?.takeIf { value ->
                            option.choices.any { it.value == value }
                        } ?: option.currentValue
                    var group: String? = null
                    for (item in option.choices) {
                        if (item.group != group) item.group?.let { Text(it) }
                        group = item.group
                        Option(
                            item.name,
                            "acp-${option.id}-${item.value}",
                            current == item.value,
                            enabled = !choices.busy,
                            detail = item.description,
                        ) {
                            controls.choose(mapOf(option.id to item.value))
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun AcpSignIn(agent: Agent, sessions: MachineSessions, connection: Connected) {
    var selected by remember(agent, connection) { mutableStateOf<AcpMethod?>(null) }
    var result by remember(agent, connection) { mutableStateOf<SessionResult<AcpOffers>?>(null) }
    LaunchedEffect(agent, connection, sessions.acp.busy) {
        if (!sessions.acp.busy)
            result = sessions.actions.setup(connection, acpOffers(agent.id)) { true }
    }
    if (agent.signInUnknown) Text("Sign-in could not be confirmed. You can still sign in.")
    (result as? SessionResult.Failure)?.let { Text(it.message) }
    val methods = (result as? SessionResult.Success)?.value?.auth.orEmpty()
    methods.forEachIndexed { index, method ->
        Action(method.name, "acp-sign-$index", enabled = !sessions.acp.busy) { selected = method }
    }
    val method = selected ?: return
    Text(
        "Changing this shared sign-in stops running sessions of ${agent.displayName}. History stays."
    )
    if (method.kind == "environment") {
        key(method) { Credentials(agent, sessions, connection, method) { selected = null } }
    } else {
        Action("Sign in", "acp-confirm-sign") {
            selected = null
            sessions.setups.signIn(connection, agent, method)
        }
    }
    Action("Cancel", "acp-cancel-sign") { selected = null }
}

@Composable
private fun Credentials(
    agent: Agent,
    sessions: MachineSessions,
    connection: Connected,
    method: AcpMethod,
    done: () -> Unit,
) {
    ProtectPrivateInput()
    val activity = checkNotNull(LocalActivity.current)
    val fields =
        method.variables.associateWith { name ->
            val field = remember(name) { SecretField(activity) }
            DisposableEffect(field) { onDispose { field.discard() } }
            Text(name)
            AndroidView({ field }, Modifier.fillMaxWidth())
            field.feedback?.let { Text(it) }
            field
        }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf(false) }
    if (failure) Text("Could not save the credentials. Try again.")
    val scope = rememberCoroutineScope()
    Action("Save and check", "acp-save", enabled = !busy && fields.values.all { it.valid }) {
        busy = true
        scope.launch {
            for ((name, field) in fields) {
                val call = agentSecret(agent.id, name, field.text.toString())
                if (sessions.actions.setup(connection, call) { true } !is SessionResult.Success) {
                    failure = true
                    busy = false
                    return@launch
                }
            }
            sessions.acp.check(connection, agent)
            done()
        }
    }
}
