package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

internal class AcpChanges(private val sessions: MachineSessions) {
    var busy by mutableStateOf(false)
        private set

    var message by mutableStateOf<String?>(null)
        private set

    var failure by mutableStateOf(false)
        private set

    var target by mutableStateOf<String?>(null)
        private set

    fun change(
        connection: Connected,
        call: SessionCall<AcpResult>,
        id: String?,
        progress: String,
        done: String,
    ) = run(connection, id, progress, done) { sessions.actions.setup(connection, call) { true } }

    fun check(connection: Connected, agent: Agent) =
        run(connection, agent.id, "Checking…", "Checked ${agent.displayName.marked()}.") {
            sessions.actions.models(connection, agent.id, ModelsRefresh.NOW)
        }

    private fun run(
        connection: Connected,
        id: String?,
        progress: String,
        done: String,
        request: suspend () -> SessionResult<*>?,
    ) {
        if (busy || CUSTOM_ACP !in connection.features) return
        busy = true
        target = id
        failure = false
        message = progress
        sessions.scope.launch {
            val result = request()
            busy = false
            failure =
                result !is Success || (result.value as? AcpResult)?.let { it.id == null } == true
            message =
                when {
                    !failure -> done
                    result == null || result is Failure && result.replyLost ->
                        "Connection lost. Check the list before trying again."
                    result is Failure -> result.message
                    else -> "Check the list before trying again."
                }
            sessions.connection?.let { sessions.agents.refresh(it, fresh = true) }
        }
    }
}

@Composable
internal fun AcpNotice(changes: AcpChanges, prefix: String = "") {
    val message = changes.message ?: return
    Box(Modifier.testTag("acp-result").semantics { liveRegion = LiveRegionMode.Polite }) {
        if (changes.failure) MessageLine(prefix + message) else Caption(prefix + message)
    }
}

private class Registry {
    var result by mutableStateOf<AcpResult?>(null)
    var error by mutableStateOf<String?>(null)
    var retry by mutableIntStateOf(0)

    @Composable
    fun Status() {
        val list = result
        val problem =
            error
                ?: "The list is unavailable."
                    .takeIf {
                        list != null &&
                            (list.entries == null ||
                                list.cached == true && list.entries.isNullOrEmpty())
                    }
        when {
            problem != null -> {
                MessageLine(problem)
                Action("Try again", "acp-retry") {
                    retry++
                }
            }
            list == null -> Caption("Loading agents…")
            list.cached == true -> Caption("Showing the saved list.")
        }
    }
}

@Composable
private fun registry(
    connection: Connected,
    sessions: MachineSessions,
    installed: List<Pair<String, String?>> = emptyList(),
): Registry {
    val registry = remember(sessions, connection) { Registry() }
    LaunchedEffect(registry, registry.retry, installed) {
        registry.error = null
        registry.result = null
        when (val read = sessions.actions.setup(connection, acpRegistry()) { true }) {
            is Success -> registry.result = read.value
            is Failure -> registry.error = read.message
            null -> registry.error = "Connection lost."
        }
    }
    return registry
}

private val signInAction =
    Regex(
        """^(?:sign\s*in|log\s*in|authenticate|connect|continue|use|open|authorize)\b""",
        RegexOption.IGNORE_CASE,
    )

private fun displayCommand(command: String, args: List<String>) =
    (listOf(command) + args).joinToString(" ", transform = ::display)

private val simple = Regex("[a-zA-Z0-9_./@:=+-]+")

private fun display(value: String) =
    if (simple.matches(value)) value else JsonPrimitive(value).toString()

@Composable
private fun Review(
    name: String,
    computer: String,
    command: String,
    args: List<String>,
    defaults: Map<String, String>?,
    variables: List<String>,
    update: Boolean,
    back: () -> Unit,
    pending: Boolean = false,
    needsSecrets: Boolean = false,
    available: Boolean = true,
    confirm: () -> Unit,
) {
    val action = if (update) "Update" else "Add"
    BackHandler(onBack = back)
    Page("$action agent", back) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            Text("$action ${name.marked()}? It runs as you on $computer.")
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
            ) {
                Text(
                    displayCommand(command, args),
                    Modifier.fillMaxWidth().padding(14.dp),
                    fontFamily = FontFamily.Monospace,
                )
            }
            variables.forEach { Text(it, fontFamily = FontFamily.Monospace) }
            defaults?.forEach { (key, value) ->
                Text("$key=${display(value)}", fontFamily = FontFamily.Monospace)
            }
            if (!available) Caption("Reconnect to $computer to add an agent.")
            if (needsSecrets) Action("Enter secrets again", "acp-reenter", onClick = back)
            else
                Action(
                    if (pending) "Adding…" else action,
                    "acp-confirm",
                    enabled = available && !pending,
                    look = Look.FILLED,
                    onClick = confirm,
                )
        }
    }
}

@Composable
internal fun Install(
    entry: AcpEntry,
    sessions: MachineSessions,
    connection: Connected,
    computer: String,
    back: () -> Unit,
    close: () -> Unit = back,
) {
    val update = entry.update != null
    Review(
        entry.name,
        computer,
        entry.command,
        entry.args,
        entry.defaults,
        emptyList(),
        update,
        back,
    ) {
        sessions.acp.change(
            connection,
            installAcp(entry),
            entry.update,
            if (update) "Updating ${entry.name}…" else "Adding ${entry.name}…",
            if (update) "Updated ${entry.name}." else "Added ${entry.name}.",
        )
        close()
    }
}

@Composable
internal fun AddAgent(computers: List<AgentComputer>, machines: List<Machine>, close: () -> Unit) {
    var selected by retain { mutableStateOf(computers.firstOrNull()?.machine?.entry?.id) }
    var own by retain { mutableStateOf(false) }
    val computer =
        computers.find { it.machine.entry.id == selected }
            ?: computers.firstOrNull()?.takeUnless { own }
    val machine = computer?.machine ?: machines.find { own && it.entry.id == selected }
    if (machine == null) {
        LaunchedEffect(Unit) { close() }
        return
    }
    key(machine.entry.id) {
        val installed =
            computer?.listed.orEmpty().filter { it.acp != null }.map { it.id to it.version }
        val registry =
            if (computer == null || (!own && computer.sessions.acp.busy)) null
            else registry(computer.connection, computer.sessions, installed)
        var search by remember { mutableStateOf("") }
        var choice by remember(computer?.connection) { mutableStateOf<AcpEntry?>(null) }
        if (own) {
            OwnCommand(machine.name.marked(), computer, { own = false }, close)
            return
        }
        val sessions = checkNotNull(computer).sessions
        val changes = sessions.acp
        val connection = computer.connection
        val entry = choice
        if (entry != null)
            Install(entry, sessions, connection, computer.name, { choice = null }, close)
        else {
            BackHandler(onBack = close)
            Page("Add agent", close) {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    item {
                        if (computers.size == 1) Caption(computer.name)
                        else
                            Column(Modifier.selectableGroup()) {
                                for (c in computers) Option(
                                    c.name,
                                    "acp-computer-${c.machine.entry.id}",
                                    c == computer,
                                ) {
                                    selected = c.machine.entry.id
                                }
                            }
                    }
                    item {
                        Action("Use your own command", "acp-own", enabled = !changes.busy) {
                            selected = machine.entry.id
                            own = true
                        }
                    }
                    item {
                        OutlinedTextField(
                            search,
                            { search = it },
                            Modifier.fillMaxWidth().testTag("acp-search"),
                            label = { Text("Search agents") },
                            singleLine = true,
                        )
                    }
                    item { if (registry == null) AcpNotice(changes) else registry.Status() }
                    val matches =
                        registry?.result?.entries?.filter {
                            "${it.name} ${it.description}"
                                .contains(search.trim(), ignoreCase = true)
                        }
                    if (
                        matches?.isEmpty() == true &&
                            (registry.result?.cached != true ||
                                registry.result?.entries?.isNotEmpty() == true)
                    )
                        item { Caption("No matches") }
                    items(matches.orEmpty()) { row ->
                        Row(
                            Modifier.fillMaxWidth()
                                .clickable(
                                    enabled = !row.missing && !changes.busy,
                                    role = Role.Button,
                                ) {
                                    choice = row
                                }
                                .testTag("acp-${row.key}")
                                .heightIn(min = touchTarget)
                                .padding(vertical = 10.dp),
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            AgentIcon("", size = 24.dp)
                            Column(Modifier.weight(1f)) {
                                Text(row.name, style = MaterialTheme.typography.titleMedium)
                                if (row.description.isNotEmpty()) Caption(row.description)
                                Availability(row, computer.name)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Availability(row: AcpEntry, computer: String) {
    if (row.missing) Caption("${row.command} is missing on $computer.")
    else if (row.update != null) Caption("Update to ${row.version}")
}

@Composable
internal fun AcpActions(
    agent: Agent,
    sessions: MachineSessions,
    connection: Connected,
    computer: String,
    update: (AcpEntry) -> Unit,
) {
    val details = agent.acp ?: return
    if (CUSTOM_ACP !in connection.features) return
    val changes = sessions.acp
    val registry =
        if (
            changes.busy ||
                agent.version == null &&
                    (agent.state == AgentState.READY || agent.state == AgentState.SIGNED_OUT)
        )
            null
        else key(sessions, agent.version) { registry(connection, sessions) }
    var removing by remember(sessions, connection) { mutableStateOf(false) }
    val name = agent.displayName.marked()
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (changes.target == agent.id) AcpNotice(changes)
        details.program?.let { program ->
            Text(displayCommand(program.command, program.args), fontFamily = FontFamily.Monospace)
            program.variables.forEach { Text(it, fontFamily = FontFamily.Monospace) }
        }
        if (agent.state == AgentState.SIGNED_OUT)
            details.auth.forEachIndexed { index, method ->
                val label =
                    if (signInAction.containsMatchIn(method.name.trim())) method.name
                    else "Sign in with ${method.name}"
                Action(label, "acp-sign-$index", enabled = !changes.busy) {
                    changes.change(
                        connection,
                        signInAcp(agent.id, method.id),
                        agent.id,
                        "Signing in…",
                        "Signed in to $name.",
                    )
                }
            }
        Action("Check again", "acp-check", enabled = !changes.busy) {
            changes.check(connection, agent)
            if (registry != null) registry.retry++
        }
        registry?.Status()
        registry
            ?.result
            ?.entries
            ?.find { it.update == agent.id }
            ?.let { entry ->
                if (entry.missing) Availability(entry, computer)
                else
                    Action("Update to ${entry.version}", "acp-update", enabled = !changes.busy) {
                        update(entry)
                    }
            }
        Action("Remove", "acp-remove", enabled = !changes.busy, look = Look.DANGER) {
            removing = true
        }
    }
    if (removing)
        Confirm(
            "Remove $name from $computer?\n\n" +
                "Its command, its variables and your settings for it are removed from " +
                "$computer. Its program and your conversations stay. You can add it again.",
            "Remove",
            { removing = false },
        ) {
            removing = false
            changes.change(
                connection,
                removeAcp(agent.id),
                agent.id,
                "Removing $name…",
                "Removed $name.",
            )
        }
}

private class Variable {
    var name by mutableStateOf("")
}

@Composable
private fun OwnCommand(
    computerName: String,
    computer: AgentComputer?,
    back: () -> Unit,
    close: () -> Unit,
) {
    ProtectPrivateInput()
    val activity = checkNotNull(LocalActivity.current)
    val variables = retain { mutableStateListOf<Variable>() }
    val restored = remember { variables.toSet() }
    val fields = variables.associateWith { variable ->
        key(variable) {
            val field = remember { SecretField(activity) }
            DisposableEffect(field) { onDispose { field.discard() } }
            field
        }
    }
    var name by retain { mutableStateOf("") }
    var command by retain { mutableStateOf("") }
    var arguments by retain { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var serverError by remember { mutableStateOf<String?>(null) }
    var reviewing by retain { mutableStateOf(false) }
    val changes = computer?.sessions?.acp
    var submitted by retain { mutableStateOf(false) }
    if (submitted && changes?.busy != true) {
        LaunchedEffect(Unit) {
            if (changes?.failure == true) {
                serverError = changes.message
                submitted = false
                reviewing = false
            } else close()
        }
    }
    val args = if (arguments.isEmpty()) emptyList() else arguments.lines()
    if (reviewing) {
        Review(
            name.trim(),
            computerName,
            command.trim(),
            args,
            null,
            variables.map { it.name },
            false,
            { if (submitted) close() else reviewing = false },
            pending = submitted,
            needsSecrets = !submitted && fields.values.any { !it.valid },
            available = computer != null,
        ) {
            if (computer == null || changes == null) return@Review
            val call =
                addAcp(
                    name.trim(),
                    command.trim(),
                    args,
                    fields.entries.associate { (variable, field) ->
                        variable.name to field.text.toString()
                    },
                )
            submitted = true
            changes.change(
                computer.connection,
                call,
                null,
                "Adding ${name.trim()}…",
                "Added ${name.trim()}.",
            )
        }
        return
    }
    BackHandler(onBack = back)
    Page("Use your own command", back) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Caption(
                if (computer == null) "Reconnect to $computerName to add an agent."
                else computerName
            )
            serverError?.let { MessageLine(it) }
            OutlinedTextField(
                name,
                { name = it },
                Modifier.fillMaxWidth().testTag("acp-name"),
                label = { Text("Name") },
                singleLine = true,
            )
            OutlinedTextField(
                command,
                { command = it },
                Modifier.fillMaxWidth().testTag("acp-command"),
                label = { Text("Command") },
                singleLine = true,
            )
            OutlinedTextField(
                arguments,
                { arguments = it },
                Modifier.fillMaxWidth().testTag("acp-args"),
                label = { Text("Arguments") },
                supportingText = { Text("One argument per line") },
            )
            Text("Secret variables", style = MaterialTheme.typography.titleMedium)
            variables.forEachIndexed { index, variable ->
                key(variable) {
                    OutlinedTextField(
                        variable.name,
                        { variable.name = it },
                        Modifier.fillMaxWidth().testTag("acp-key-$index"),
                        label = { Text("Variable name") },
                        singleLine = true,
                    )
                    val color = MaterialTheme.colorScheme.onSurface.toArgb()
                    val field = fields.getValue(variable)
                    AndroidView(
                        factory = { field },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        update = {
                            it.setTextColor(color)
                            it.hint =
                                if (variable in restored) "Enter secret again" else "Secret value"
                            it.contentDescription = "Secret value for ${variable.name}"
                        },
                    )
                    field.feedback?.let { MessageLine(it) }
                    Action("Remove variable", "acp-delete-$index") {
                        variables.remove(variable)
                    }
                }
            }
            if (variables.size < 32)
                Action("Add variable", "acp-variable") {
                    variables.add(Variable())
                }
            error?.let { MessageLine(it) }
            Action(
                "Continue",
                "acp-review",
                enabled = computer != null && name.isNotBlank() && command.isNotBlank(),
                look = Look.FILLED,
            ) {
                serverError = null
                error =
                    when {
                        !validAcpCommand(name.trim(), command.trim(), args) ->
                            "Check the name, command and arguments."
                        variables.any { !validEnvName(it.name) || it.name == "__proto__" } ||
                            variables.distinctBy { it.name }.size != variables.size ->
                            "Use a different name for each variable, with letters, numbers and underscores."
                        fields.values.any {
                            !it.valid || !validSecretValue(it.text.toString())
                        } -> "Enter at least four characters for each secret."
                        else -> null
                    }
                reviewing = error == null
            }
        }
    }
}
