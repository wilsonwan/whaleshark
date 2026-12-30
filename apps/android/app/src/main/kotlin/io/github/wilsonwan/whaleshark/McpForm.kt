package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MAX_MCP_SERVERS
import io.github.wilsonwan.whaleshark.protocol.MCP_COMMAND_STARTUP
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.sessions.mcp.McpAccess
import io.github.wilsonwan.whaleshark.sessions.mcp.McpDraft
import io.github.wilsonwan.whaleshark.sessions.mcp.McpField
import io.github.wilsonwan.whaleshark.sessions.mcp.McpInput
import io.github.wilsonwan.whaleshark.sessions.mcp.McpProblems
import io.github.wilsonwan.whaleshark.sessions.mcp.canSignIn
import io.github.wilsonwan.whaleshark.sessions.mcp.draft
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val side = Modifier.fillMaxWidth().padding(horizontal = 20.dp)

/**
 * The text that is typed. It stays while the phone turns or folds, but it is in no saved state,
 * because a person can type a key in the wrong field.
 */
private class McpForm(start: McpDraft, val expectedHub: String?, val original: McpServer?) {
    var draft by mutableStateOf(start)
    var checked by mutableStateOf(false)
    var more by mutableStateOf(start.fields.isNotEmpty())
    var local by mutableStateOf<String?>(null)
    /** The computers that may use it on the hub, or null for every one. */
    var computers by mutableStateOf<List<String>?>(null)
}

/** Adds a server, or edits the one with the id [id]. */
@Composable
internal fun McpFormPage(
    machine: Machine,
    machines: List<Machine>,
    id: String?,
    back: (() -> Unit)?,
    leave: () -> Unit,
) {
    val origin = machine.sessions ?: return
    val list = origin.mcpList()
    val old = list?.servers?.find { it.id == id }
    if (id != null && old == null) {
        Page("Edit", back) {
            if (list == null) ConnectionStatus(machine.state())
            else Quiet(LineIcons.plug, "This server is no longer on ${origin.name}.")
        }
        return
    }
    val used = LocalHub.current?.choice?.state?.collectAsState()?.value?.used
    val form =
        retain(origin, id) {
            McpForm(old?.draft() ?: origin.mcp.copied ?: McpDraft(), used, old)
        }
    val target = machines.find { it.entry.id == form.local } ?: machine
    val sessions = target.sessions ?: origin
    val book = sessions.mcp
    val servers = sessions.mcpList()?.servers.orEmpty()
    val hubBook = LocalHub.current?.mcp
    DisposableEffect(book) {
        origin.mcp.copied = null
        onDispose { book.forget(McpBook.FORM) }
    }
    DisposableEffect(hubBook) {
        onDispose { hubBook?.changes?.forget(HubMcpBook.ADD) }
    }
    val draft = form.draft
    val home = machine.mcpHub(machines)
    val place = home?.takeIf { old == null && it.isHub && it.shared != null }
    val hub = place?.takeIf { form.local == null }
    val full = old == null && servers.size >= MAX_MCP_SERVERS
    val blocked =
        old == null &&
            (used != form.expectedHub ||
                used != null &&
                    (place?.hub?.computer != used ||
                        machine.state() !is MachineState.Connected ||
                        form.local != null &&
                            (target.entry.id != form.local || target.sessions == null)))
    fun check(): McpProblems {
        if (hub == null)
            return draft.problems(old, servers.filter { it !== old }.map { it.name }.toSet())
        val found = draft.problems()
        val name = hubNameProblem(draft.name.trim(), hub.list) ?: return found
        return found.copy(inputs = found.inputs + (McpInput.NAME to name))
    }
    val problems = if (form.checked) check() else McpProblems()
    val state = target.state()
    val connected = state is MachineState.Connected
    val shared = old != null && home?.isHub == true && home.shared(old.id) != null
    val startup =
        draft.program &&
            hub == null &&
            !shared &&
            state is MachineState.Connected &&
            MCP_COMMAND_STARTUP in state.features
    val saving = book.busy(McpBook.FORM) || hubBook?.changes?.busy(HubMcpBook.ADD) == true
    fun edit(change: McpDraft.() -> McpDraft) {
        if (!saving) form.draft = form.draft.change()
    }
    fun save() {
        form.checked = true
        val found = check()
        if (found.fields.isNotEmpty() || found.inputs.keys.any { it in inMore }) form.more = true
        if (!found.none) return
        if (hub == null || hubBook == null) return book.save(draft, form.original, leave)
        hubBook.add(hub, draft.definition(), form.computers) {
            leave()
            hub.machine?.sessions?.mcp?.offer(it)
        }
    }
    Page(
        if (old == null) "Add a server" else "Edit ${old.name}",
        back,
        Modifier.testTag("mcp-form"),
        detail = ofComputer(target, machines),
        bottom = {
            Column(side.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
                val offline = offline(sessions.name, state)
                if (blocked) Caption("Connection changed. Open the form again.")
                else if (offline != null) OfflineLine(offline)
                else if (full)
                    Caption("${target.name} is full. Choose another computer under More.")
                else
                    (hubBook?.changes?.problem(HubMcpBook.ADD) ?: book.problem(McpBook.FORM))?.let {
                        McpProblem(it, sessions)
                    }
                Action(
                    when {
                        saving -> "Saving…"
                        old == null -> "Add"
                        else -> "Save"
                    },
                    "mcp-save",
                    Modifier.fillMaxWidth(),
                    enabled = connected && !blocked && !full && !saving,
                    look = Look.FILLED,
                    onClick = ::save,
                )
            }
        },
    ) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            if (old == null)
                Segments(
                    listOf(
                        Segment("Web address", "mcp-kind-web"),
                        Segment("Program", "mcp-kind-program"),
                    ),
                    if (draft.program) 1 else 0,
                    side,
                    enabled = !saving,
                ) {
                    edit { copy(program = it == 1) }
                }
            Input(
                draft.name,
                "Name",
                "mcp-name",
                problems.inputs[McpInput.NAME],
                side,
                "Such as docs, in lower-case letters",
            ) {
                edit { copy(name = it) }
            }
            if (draft.program) Program(draft, problems, hub?.hub?.name, ::edit)
            else Web(draft, problems, ::edit)
            if (hub != null) {
                var how by remember { mutableStateOf(false) }
                Box(side) {
                    DetailsToggle("How this works", "mcp-how", how) { how = !how }
                }
                if (how) HubSees(hub.hub.name, draft.program)
            }
            Box(side) {
                DetailsToggle("More", "mcp-more", form.more) { form.more = !form.more }
            }
            if (form.more) {
                if (place != null) WhereItRuns(place, form, machines, !saving)
                More(draft, old == null && hub == null, problems, ::edit)
            }
            if (startup)
                SwitchRow(
                    "Start with every session",
                    "mcp-start-with-session",
                    draft.startWithSession == true,
                    "The server normally starts when an agent uses a tool. Turn this on for a file watcher that needs to run from the start.",
                    enabled = !saving,
                ) {
                    edit { copy(startWithSession = it) }
                }
        }
    }
}

private val inMore = setOf(McpInput.CLIENT_ID, McpInput.FIELDS)

private typealias Edit = (McpDraft.() -> McpDraft) -> Unit

@Composable
private fun Input(
    value: String,
    label: String,
    tag: String,
    problem: String?,
    modifier: Modifier,
    help: String? = null,
    lines: Boolean = false,
    keyboard: KeyboardType = KeyboardType.Text,
    change: (String) -> Unit,
) =
    OutlinedTextField(
        value,
        change,
        modifier.testTag(tag),
        label = { Text(label) },
        supportingText = (problem ?: help)?.let { { Text(it) } },
        isError = problem != null,
        singleLine = !lines,
        minLines = if (lines) 2 else 1,
        keyboardOptions =
            KeyboardOptions(
                KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = keyboard,
                imeAction = if (lines) ImeAction.Default else ImeAction.Next,
            ),
    )

@Composable
private fun Web(draft: McpDraft, problems: McpProblems, edit: Edit) {
    Input(
        draft.address,
        "Web address",
        "mcp-url",
        problems.inputs[McpInput.ADDRESS],
        side,
        "Starts with https://",
        keyboard = KeyboardType.Uri,
    ) {
        edit { copy(address = it) }
    }
    Caption("Agents can send data to this address, also in folders you do not trust.", side)
}

@Composable
private fun Program(draft: McpDraft, problems: McpProblems, hub: String?, edit: Edit) {
    Input(
        draft.command,
        "Program",
        "mcp-program",
        problems.inputs[McpInput.COMMAND],
        side,
        "Its name, such as npx, or its full path",
    ) {
        edit { copy(command = it) }
    }
    Input(
        draft.arguments,
        "Arguments",
        "mcp-args",
        problems.inputs[McpInput.ARGUMENTS],
        side,
        "One on each line",
        lines = true,
    ) {
        edit { copy(arguments = it) }
    }
    Caption(
        if (hub == null) "Agents can run this program as you, in the folders you trust."
        else "Agents can run this program as you on $hub, outside your folders.",
        side,
    )
}

/** Asks where a new server runs, on a computer that uses a hub. */
@Composable
private fun WhereItRuns(
    place: McpHub,
    form: McpForm,
    machines: List<Machine>,
    enabled: Boolean,
) {
    Column(Modifier, Arrangement.spacedBy(8.dp)) {
        Group("Where it runs")
        Option("On the hub", "mcp-on-hub", form.local == null, enabled) {
            form.local = null
        }
        for (one in machines) {
            if (one.state() !is MachineState.Connected || one.sessions?.mcpList() == null) continue
            val id = one.entry.id
            Option("Only on ${one.name}", "mcp-only-$id", form.local == id, enabled) {
                form.local = id
            }
        }
        if (form.local == null) {
            Caption(HUB_NAME, side)
            WhoMayUse(place.members, form.computers, enabled) { form.computers = it }
        }
    }
}

@Composable
private fun More(draft: McpDraft, offers: Boolean, problems: McpProblems, edit: Edit) {
    if (!draft.program) Access(draft, problems, edit)
    Column {
        Group(
            if (draft.program) "Variables" else "Headers",
            "Turn on Keep secret for a key. You are asked for it after you save.",
        )
        problems.inputs[McpInput.FIELDS]?.let { Box(side) { MessageLine(it) } }
        draft.fields.forEachIndexed { index, field ->
            FieldEditor(field, index, draft.program, problems.fields[index]) { next ->
                edit {
                    copy(
                        fields =
                            fields.toMutableList().apply {
                                if (next == null) removeAt(index) else set(index, next)
                            }
                    )
                }
            }
        }
        Box(side.padding(top = 4.dp)) {
            Action(
                if (draft.program) "Add a variable" else "Add a header",
                "mcp-field-add",
                icon = LineIcons.plus,
            ) {
                edit { copy(fields = fields + McpField()) }
            }
        }
    }
    if (offers)
        SwitchRow(
            "On for every session",
            "mcp-new-on",
            draft.enabled,
            "Otherwise it is off until you turn it on.",
        ) {
            edit { copy(enabled = it) }
        }
}

@Composable
private fun Access(draft: McpDraft, problems: McpProblems, edit: Edit) {
    Column(Modifier, Arrangement.spacedBy(8.dp)) {
        Text("What it asks for", side, style = MaterialTheme.typography.titleSmall)
        Segments(
            listOf(
                Segment("Sign-in", "mcp-access-sign-in"),
                Segment("Key", "mcp-access-key"),
                Segment("Nothing", "mcp-access-open"),
            ),
            draft.access.ordinal,
            side,
        ) {
            edit { entering(McpAccess.entries[it]) }
        }
        Caption(
            when (draft.access) {
                McpAccess.SIGN_IN ->
                    if (draft.address.isBlank() || canSignIn(draft.address.trim()))
                        "You sign in with the browser of this phone after you save."
                    else "A sign-in needs an address that starts with https://."
                McpAccess.KEY ->
                    if (draft.fields.any { it.secret }) "You are asked for the key after you save."
                    else
                        "You are asked for the key after you save. It is sent as the header Authorization, unless you add a secret header below."
                McpAccess.OPEN -> "Anyone who knows the address can use it."
            },
            side,
        )
    }
    if (draft.access == McpAccess.SIGN_IN)
        Input(
            draft.clientId,
            "Client ID",
            "mcp-client-id",
            problems.inputs[McpInput.CLIENT_ID],
            side,
            "Only for a sign-in that wants you to register an app first",
        ) {
            edit { copy(clientId = it) }
        }
}

@Composable
private fun FieldEditor(
    field: McpField,
    index: Int,
    program: Boolean,
    problem: String?,
    change: (McpField?) -> Unit,
) {
    val number = index + 1
    val kind = if (program) "Variable" else "Header"
    Column(side.padding(top = 8.dp), Arrangement.spacedBy(4.dp)) {
        Row(Modifier, Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            Input(
                field.name,
                "$kind $number",
                "mcp-field-$index",
                problem,
                modifier = Modifier.weight(1f),
            ) {
                change(field.copy(name = it))
            }
            IconAction(LineIcons.trash, "Remove $kind $number", "mcp-field-remove-$index") {
                change(null)
            }
        }
        if (!field.secret)
            Input(
                field.value,
                "Value of ${field.name.ifBlank { "$kind $number" }}",
                "mcp-value-$index",
                null,
                modifier = Modifier.fillMaxWidth(),
            ) {
                change(field.copy(value = it))
            }
        SwitchRow("Keep secret", "mcp-secret-$index", field.secret, side = 0.dp) {
            change(field.copy(secret = it, value = if (it) "" else field.value))
        }
    }
}
