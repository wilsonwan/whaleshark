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
private class McpForm(start: McpDraft) {
    var draft by mutableStateOf(start)
    var checked by mutableStateOf(false)
    var more by mutableStateOf(start.fields.isNotEmpty())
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
    val sessions = machine.sessions ?: return
    val book = sessions.mcp
    val servers = sessions.mcpList()?.servers.orEmpty()
    val old = servers.find { it.id == id }
    if (id != null && old == null) {
        Page("Edit", back) {
            Quiet(LineIcons.plug, "This server is no longer on ${sessions.name}.")
        }
        return
    }
    val form = retain { McpForm(old?.draft() ?: book.copied ?: McpDraft()) }
    DisposableEffect(book) {
        book.copied = null
        onDispose { book.forget(McpBook.FORM) }
    }
    val draft = form.draft
    val problems =
        if (form.checked) draft.problems(old, servers.filter { it !== old }.map { it.name }.toSet())
        else McpProblems()
    val connected = machine.state() is MachineState.Connected
    val saving = book.busy(McpBook.FORM)
    fun edit(change: McpDraft.() -> McpDraft) {
        if (!saving) form.draft = form.draft.change()
    }
    fun save() {
        form.checked = true
        val found = draft.problems(old, servers.filter { it !== old }.map { it.name }.toSet())
        if (found.fields.isNotEmpty() || found.inputs.keys.any { it in inMore }) form.more = true
        if (found.none) book.save(draft, old, leave)
    }
    Page(
        if (old == null) "Add a server" else "Edit ${old.name}",
        back,
        Modifier.testTag("mcp-form"),
        detail = ofComputer(machine, machines),
        bottom = {
            Column(side.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
                if (!connected) MessageLine("Not connected to ${sessions.name}.")
                else book.problem(McpBook.FORM)?.let { MessageLine(it) }
                Action(
                    when {
                        saving -> "Saving…"
                        old == null -> "Add"
                        else -> "Save"
                    },
                    "mcp-save",
                    Modifier.fillMaxWidth(),
                    enabled = connected && !saving,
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
            if (draft.program) Program(draft, problems, ::edit) else Web(draft, problems, ::edit)
            Box(side) {
                DetailsToggle("More", "mcp-more", form.more) { form.more = !form.more }
            }
            if (form.more) More(draft, old, problems, ::edit)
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
    Caption("Agents can send data to this address, also in projects you do not trust.", side)
}

@Composable
private fun Program(draft: McpDraft, problems: McpProblems, edit: Edit) {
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
    Caption("Agents can run this program as you, in the folders of projects you trust.", side)
}

@Composable
private fun More(draft: McpDraft, old: McpServer?, problems: McpProblems, edit: Edit) {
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
    if (old == null)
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
