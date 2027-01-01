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
import java.util.UUID
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

internal class AcpChanges(private val sessions: MachineSessions) {
    var keepOpen: () -> (() -> Unit) = { {} }

    var interruptedDownload by mutableStateOf(false)
        private set

    var busy by mutableStateOf(false)
        private set

    var message by mutableStateOf<String?>(null)
        private set

    var failure by mutableStateOf(false)
        private set

    var target by mutableStateOf<String?>(null)
        private set

    var completed by mutableStateOf<String?>(null)
        private set

    var cancelling by mutableStateOf(false)
        private set

    fun cancel(connection: Connected, requestId: String) {
        if (!busy || cancelling) return
        cancelling = true
        sessions.scope.launch {
            val result = sessions.actions.setup(connection, cancelAcpDownload(requestId)) { busy }
            if (result is Failure && busy) {
                cancelling = false
                message = result.message
            }
        }
    }

    fun change(
        connection: Connected,
        call: SessionCall<AcpResult>,
        id: String?,
        progress: String,
        done: String,
        requestId: String? = null,
    ) =
        run(connection, id, progress, done, download = requestId != null) {
            val events = requestId?.let {
                sessions.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    sessions.link.events.collect { event ->
                        if (
                            sessions.connection === connection &&
                                event.name == "agents.setupOutput" &&
                                readSetupOutput(event.data).run == requestId
                        )
                            message = "Checking…"
                    }
                }
            }
            val release = requestId?.let { keepOpen() }
            try {
                sessions.actions.setup(connection, call) { true }
            } finally {
                events?.cancel()
                release?.invoke()
            }
        }

    fun check(connection: Connected, agent: Agent) =
        run(connection, agent.id, "Checking…", "Checked ${agent.displayName.marked()}.") {
            sessions.actions.models(connection, agent.id, ModelsRefresh.NOW)
        }

    private fun run(
        connection: Connected,
        id: String?,
        progress: String,
        done: String,
        download: Boolean = false,
        request: suspend () -> SessionResult<*>?,
    ) {
        if (busy || CUSTOM_ACP !in connection.features) return
        busy = true
        interruptedDownload = false
        completed = null
        cancelling = false
        target = id
        failure = false
        message = progress
        sessions.scope.launch {
            val result = request()
            busy = false
            if (result is Success) completed = (result.value as? AcpResult)?.id
            failure =
                result !is Success || (result.value as? AcpResult)?.let { it.id == null } == true
            val lost = result == null || result is Failure && result.replyLost
            interruptedDownload =
                download && failure && (lost || sessions.connection !== connection)
            message =
                when {
                    !failure -> done
                    lost -> "Connection lost. Check the list before trying again."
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

private val sensitive =
    Regex("token|secret|pass|key|auth|credential|private|cookie|bearer", RegexOption.IGNORE_CASE)

@Composable
private fun RegistryLinks(entry: AcpEntry) {
    entry.docs?.let { OpenPage(it, "Documentation", "acp-docs-${entry.key}") { true } }
    entry.source?.let { OpenPage(it, "Source", "acp-source-${entry.key}") { true } }
}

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
    entry: AcpEntry? = null,
    notice: @Composable () -> Unit = {},
    confirm: () -> Unit,
) {
    val action = if (update) "Update" else if (entry?.download != null) "Install" else "Add"
    BackHandler(onBack = back)
    Page("$action agent", back) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            Text("$action ${name.marked()}? It runs as you on $computer.")
            if (entry != null) {
                Caption("Version ${entry.version}")
                entry.download?.bytes?.let { Caption("$it bytes") }
                RegistryLinks(entry)
            }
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
                Text(
                    if (sensitive.containsMatchIn(key)) key else "$key=${display(value)}",
                    fontFamily = FontFamily.Monospace,
                )
            }
            notice()
            if (!available) Caption("Reconnect to $computer to add an agent.")
            if (needsSecrets) Action("Enter secrets again", "acp-reenter", onClick = back)
            else
                Action(
                    if (pending && entry == null) "Adding…" else action,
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
    installed: (String) -> Unit = {},
) {
    val changes = sessions.acp
    val update = entry.update != null
    val modern = ACP_DOWNLOADS in connection.features
    var submitted by retain(connection, entry) { mutableStateOf(false) }
    var request by retain(connection, entry) { mutableStateOf<String?>(null) }
    val pending = submitted && changes.busy
    if (submitted && !changes.busy && !changes.failure) {
        LaunchedEffect(Unit) {
            changes.completed?.let(installed)
            close()
        }
    }
    Review(
        entry.name,
        computer,
        entry.command,
        entry.args,
        entry.defaults,
        emptyList(),
        update,
        { if (!pending) back() },
        pending = changes.busy,
        entry = entry,
        available = modern || entry.download == null,
        notice = {
            if (submitted) {
                AcpNotice(changes)
                request?.let { id ->
                    if (pending)
                        Action(
                            if (changes.cancelling) "Cancelling…" else "Cancel",
                            "acp-cancel",
                            enabled = !changes.cancelling,
                        ) {
                            changes.cancel(connection, id)
                        }
                }
            }
        },
    ) {
        if (changes.busy) return@Review
        val id = if (entry.download != null) UUID.randomUUID().toString() else null
        request = id
        submitted = true
        changes.change(
            connection,
            if (id == null) installAcp(entry) else downloadAcp(entry, id),
            entry.update,
            if (id != null) "Downloading…"
            else if (update) "Updating ${entry.name}…" else "Adding ${entry.name}…",
            if (update) "Updated ${entry.name}." else "Added ${entry.name}.",
            id,
        )
        if (!modern) close()
    }
}

@Composable
internal fun AddAgent(
    computers: List<AgentComputer>,
    machines: List<Machine>,
    installedAgent: (String) -> Unit,
    close: () -> Unit,
) {
    var selected by retain { mutableStateOf(computers.firstOrNull()?.machine?.entry?.id) }
    var own by retain { mutableStateOf(false) }
    val computer = computers.find { it.machine.entry.id == selected }

    val machine = computer?.machine ?: machines.find { it.entry.id == selected }
    if (machine == null) {
        LaunchedEffect(Unit) { close() }
        return
    }
    key(machine.entry.id) {
        val installed =
            computer?.listed.orEmpty().filter { it.acp != null }.map { it.id to it.version }
        val registry =
            if (
                computer == null ||
                    (!own &&
                        computer.sessions.acp.busy &&
                        ACP_DOWNLOADS !in computer.connection.features)
            )
                null
            else registry(computer.connection, computer.sessions, installed)
        var search by retain { mutableStateOf("") }
        var choice by retain(computer?.connection) { mutableStateOf<AcpEntry?>(null) }
        if (own) {
            OwnCommand(machine.name.marked(), computer, { own = false }, close)
            return
        }
        if (computer == null) {
            BackHandler(onBack = close)
            Page("Add agent", close) {
                val changes = machine.sessions?.acp
                if (changes?.interruptedDownload == true) AcpNotice(changes)
                Caption("Reconnect to ${machine.name.marked()} to add an agent.")
            }
            return
        }
        val sessions = computer.sessions
        val changes = sessions.acp
        val connection = computer.connection
        val entry = choice
        if (entry != null)
            Install(
                entry,
                sessions,
                connection,
                computer.name,
                { choice = null },
                close,
                installedAgent,
            )
        else {
            BackHandler(onBack = close)
            Page("Add agent", close) {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (registry == null || changes.interruptedDownload) item { AcpNotice(changes) }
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
                    item { registry?.Status() }
                    val matches =
                        registry?.result?.entries?.filter {
                            (it.download == null || ACP_DOWNLOADS in connection.features) &&
                                "${it.name} ${it.key} ${it.description}"
                                    .contains(search.trim(), ignoreCase = true)
                        }
                    if (
                        matches != null &&
                            (registry.result?.cached != true ||
                                registry.result?.entries?.isNotEmpty() == true)
                    )
                        item {
                            Caption(if (matches.size == 1) "1 match" else "${matches.size} matches")
                            if (matches.isEmpty()) Caption("Shorten or clear your search.")
                        }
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
                                RegistryLinks(row)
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
                details.registry?.overridden == true ||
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
        if (ACP_DOWNLOADS in connection.features)
            details.registry?.let { info ->
                ProgramChoice(agent.id, computer, info, changes, connection)
            }
        if (ACP_OFFERS in connection.features) AcpSignIn(agent, sessions, connection)
        else if (agent.state == AgentState.SIGNED_OUT)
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

private class ProgramFields {
    var command by mutableStateOf("")
    var arguments by mutableStateOf("")
    var checked by mutableStateOf(false)
    val args
        get() = if (arguments.isEmpty()) emptyList() else arguments.lines()

    fun validate(): Boolean {
        checked = true
        return validAcpProgram(command.trim()) && validAcpArguments(args)
    }

    @Composable
    fun Show(enabled: Boolean = true) {
        val badCommand = checked && !validAcpProgram(command.trim())
        val badArgs = checked && !validAcpArguments(args)
        OutlinedTextField(
            command,
            { command = it },
            Modifier.fillMaxWidth().testTag("acp-command"),
            label = { Text("Command") },
            singleLine = true,
            isError = badCommand,
            enabled = enabled,
        )
        if (badCommand)
            MessageLine("Enter a program name or absolute path of up to 4,096 characters.")
        OutlinedTextField(
            arguments,
            { arguments = it },
            Modifier.fillMaxWidth().testTag("acp-args"),
            label = { Text("Arguments") },
            supportingText = { Text("One argument per line") },
            isError = badArgs,
            enabled = enabled,
        )
        if (badArgs) MessageLine("Enter up to 64 arguments of up to 4,096 characters each.")
    }
}

@Composable
private fun ProgramChoice(
    id: String,
    computer: String,
    info: AcpRegistry,
    changes: AcpChanges,
    connection: Connected,
) {
    val source = if (info.overridden) "Local command" else "Registry program"
    Caption("$source · ${info.key} ${info.version}")
    var editing by remember(id, connection) { mutableStateOf(false) }
    var saving by remember(id, connection) { mutableStateOf(false) }
    if (saving && !changes.busy) {
        LaunchedEffect(Unit) {
            saving = false
            if (!changes.failure) editing = false
        }
    }
    fun save(call: SessionCall<AcpResult>) {
        saving = true
        changes.change(connection, call, id, "Checking…", "Program changed.")
    }
    if (editing) {
        val fields = remember(id, connection) { ProgramFields() }
        fields.Show(!changes.busy)
        Caption("This program runs with your access on $computer.")
        Action("Save command", "acp-save-program", enabled = !changes.busy) {
            if (fields.validate()) save(setAcpProgram(id, fields.command.trim(), fields.args))
        }
        Action("Cancel", "acp-dismiss-program", enabled = !changes.busy) { editing = false }
    } else {
        Action("Use your own command", "acp-local", enabled = !changes.busy) { editing = true }
        if (info.overridden)
            Action("Use registry program", "acp-restore", enabled = !changes.busy) {
                save(setAcpProgram(id, null))
            }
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
    val program = retain { ProgramFields() }
    val command = program.command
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
    val args = program.args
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
            if (program.checked && !validAcpName(name.trim()))
                MessageLine("Enter a name of up to 128 characters.")
            program.Show()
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
                enabled = computer != null,
                look = Look.FILLED,
            ) {
                serverError = null
                if (!program.validate() || !validAcpName(name.trim())) return@Action
                error =
                    when {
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
