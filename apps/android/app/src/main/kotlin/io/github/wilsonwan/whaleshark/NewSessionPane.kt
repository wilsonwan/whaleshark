package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun NewSessionPane(machine: Machine, sessions: MachineSessions, back: () -> Unit) {
    val form = sessions.newSession
    val filter by machine.project.collectAsState()
    RetainedEffect(form) {
        form.restore(filter)
        onRetire { form.close() }
    }
    val connection = machine.state() as? Connected
    val directory = machine.directory()
    val list = remember(directory, filter) { directory.sessionList(filter) }
    val agents = sessions.agents
    val read = agents.current(connection)
    val choices = form.choices(directory, list)
    val busy = form.pending != null
    val draft = choices.draft
    val problem = choices.attachmentProblem
    val warning = draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)
    val offline = if (connection == null) "Not connected to ${machine.entry.name}." else null
    val disabled =
        when {
            busy -> "Starting the session."
            offline != null -> offline
            choices.project == null -> "Choose a project."
            read == null -> "Loading agents."
            read is SessionResult.Failure -> read.message
            choices.agent == null -> "No agent can run"
            form.unavailable -> "Choose an available model and thinking level or use Default."
            !choices.choice.offeredBy(
                connection?.let { sessions.models.offered(it, choices.agent.id) }
            ) -> "Waiting for the model list."
            warning != null -> warning
            problem != null -> problem
            !draft.sendable -> "Enter a message."
            else -> null
        }
    Column(Modifier.fillMaxSize().testTag("new-session-pane")) {
        Header(
            "New session",
            { if (form.input.suggestions != null) form.input.dismiss() else back() },
        )
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp)) {
            if (offline != null) {
                Text("Not up to date")
                MessageLine(offline)
            }
            Choice(
                "Project",
                "new-project",
                choices.project?.name,
                !busy && list.projects.size > 1,
            ) { close ->
                items(list.projects.filter { it.id != null }, key = { checkNotNull(it.id) }) {
                    project ->
                    Action(project.name, "new-project-${project.id}") {
                        form.chooseProject(checkNotNull(project.id))
                        close()
                    }
                }
            }
            if (choices.project == null)
                Text("Add a project on ${machine.entry.name} to start a session.")
            val agent = choices.agent
            Choice("Agent", "new-agent", agent?.displayName, !busy && agents.cached.isNotEmpty()) {
                close ->
                items(agents.cached) { item ->
                    val ready = item.state == AgentState.READY
                    val reason =
                        item.message?.oneLine()?.takeIf { it.isNotBlank() } ?: item.state.name
                    TextButton(
                        enabled = ready,
                        onClick = {
                            form.chooseAgent(item.id)
                            close()
                        },
                        modifier =
                            Modifier.fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("agent-${item.id}")
                                .semantics {
                                    contentDescription =
                                        if (ready) item.displayName
                                        else "${item.displayName}, $reason"
                                },
                    ) {
                        Column(Modifier.fillMaxWidth()) {
                            Text(item.displayName)
                            if (!ready) Text(reason, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
            if (connection != null) {
                when (read) {
                    null ->
                        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("loading-agents"))
                    is SessionResult.Failure -> {
                        MessageLine(read.message)
                        Action("Try again", "retry-agents") { agents.refresh(connection) }
                    }
                    is SessionResult.Success ->
                        if (agent == null) {
                            MessageLine("No agent can run")
                            read.value.firstOrNull()?.message?.let { Text(it.oneLine()) }
                        }
                }
            }
            if (agent != null && choices.mode != null)
                key(agent.id) {
                    PermissionControl(choices.mode.wire, agent.offers(), busy) {
                        form.chooseMode(agent, it)
                    }
                }
            if (connection != null && read is SessionResult.Success && agent != null) {
                ModelControls(
                    sessions.models,
                    connection,
                    agent,
                    choices.choice,
                    busy,
                    starting = true,
                ) {
                    form.chooseModel(connection, agent.id, choices.choice, it)
                }
                if (!busy && form.unavailable)
                    MessageLine(
                        "The chosen model or thinking level is no longer offered. Choose again or use Default."
                    )
                if (
                    !busy &&
                        choices.choice.model != null &&
                        sessions.models.offered(connection, agent.id) == null
                )
                    Action("Use Default", "reset-model") {
                        form.chooseModel(connection, agent.id, choices.choice, ModelChoice())
                    }
            }
            DraftField(
                form.input,
                Modifier.fillMaxWidth(),
                enabled = !busy,
                placeholder = "Describe a task or ask a question",
            )
            SuggestionList(form.input)
            DraftAttachments(form.input, draft, busy)
            problem?.let { MessageLine(it) }
            warning?.let { MessageLine(it) }
            form.failure?.let { MessageLine(it) }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().testTag("starting"))
            Button(
                enabled = disabled == null,
                onClick = { if (connection != null) form.start(connection, choices) },
                modifier =
                    Modifier.heightIn(min = 48.dp).testTag("start").semantics {
                        if (disabled != null) stateDescription = disabled
                    },
            ) {
                Text("Start")
            }
        }
    }
}

@Composable
internal fun Choice(
    label: String,
    tag: String,
    value: String?,
    enabled: Boolean,
    busy: Boolean = false,
    options: LazyListScope.(() -> Unit) -> Unit,
) {
    var open by remember(enabled) { mutableStateOf(false) }
    TextButton(
        onClick = { open = true },
        enabled = enabled,
        modifier =
            Modifier.heightIn(min = 48.dp).testTag(tag).semantics {
                contentDescription = label
                if (value != null)
                    stateDescription = revealHidden(value).text + if (busy) ", busy" else ""
            },
    ) {
        Text(
            revealHidden(if (value == null) label else "$label · $value"),
            inlineContent = marks,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (busy) CircularProgressIndicator(Modifier.size(18.dp))
    }
    if (open) {
        val close = { open = false }
        CoverConversation()
        AlertDialog(
            onDismissRequest = close,
            title = { Text(label) },
            text = { LazyColumn { options(close) } },
            confirmButton = { Action("Cancel", "cancel", onClick = close) },
        )
    }
}
