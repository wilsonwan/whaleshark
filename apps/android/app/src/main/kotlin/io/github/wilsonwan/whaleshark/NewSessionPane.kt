package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The [connections] are offered as a choice when there are several. */
@Composable
internal fun NewSessionPane(
    machine: Machine,
    sessions: MachineSessions,
    connections: List<Machine>,
    choose: (Machine) -> Unit,
    back: (() -> Unit)?,
) {
    val form = sessions.newSession
    val filter by machine.project.collectAsState()
    RetainedEffect(form) {
        form.restore(filter)
        onRetire { form.close() }
    }
    val connection = machine.state() as? Connected
    val directory = machine.directory()
    val list = remember(directory, filter) { directory.projectList(filter) }
    val agents = sessions.agents
    val read = agents.current(connection)
    val choices = form.choices(directory, list)
    val busy = form.pending != null
    val held = busy || form.dictating
    val draft = choices.draft
    val problem = choices.attachmentProblem
    val warning = draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)
    val offline = if (connection == null) "Not connected to ${machine.name}." else null
    val agent = choices.agent
    val disabled =
        when {
            busy -> "Starting the session."
            form.dictating -> "Stop the dictation first."
            offline != null -> offline
            choices.project == null -> "Choose a project."
            read == null -> "Loading agents."
            read is SessionResult.Failure -> read.message
            agent == null -> "No agent can run"
            form.unavailable -> "Choose a model and thinking level that the agent offers."
            !choices.choice.offeredBy(connection?.let { sessions.models.offered(it, agent.id) }) ->
                "Waiting for the model list."
            warning != null -> warning
            problem != null -> problem
            !draft.sendable -> "Enter a message."
            else -> null
        }
    Column(Modifier.fillMaxSize().testTag("new-session-pane")) {
        Header(
            "New session",
            back?.let {
                { if (form.input.suggestions != null) form.input.dismiss() else it() }
            },
        )
        BoxWithConstraints(Modifier.weight(1f)) {
            val room = maxHeight
            Column {
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    val project = choices.project
                    if (project == null)
                        Quiet(
                            LineIcons.folder,
                            "Add a project on ${machine.name} to start a session.",
                        )
                    else Quiet(LineIcons.squarePen, "What should be done in ${project.name}?")
                }
                Notices(room) {
                    DictationBar(form)
                    offline?.let { MessageLine(it) }
                    if (connection != null && read == null)
                        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("loading-agents"))
                    if (connection != null) AgentFailures(sessions, connection, agent)
                    if (connection != null && read is SessionResult.Success && agent == null) {
                        MessageLine("No agent can run")
                        read.value.firstOrNull()?.message?.let { Text(it.oneLine()) }
                    }
                    if (!busy && form.unavailable)
                        MessageLine(
                            "The chosen model or thinking level is no longer offered. Choose another."
                        )
                    if (
                        !busy &&
                            connection != null &&
                            agent != null &&
                            choices.choice.model != null &&
                            sessions.models.offered(connection, agent.id) == null
                    )
                        Chip("Use the agent's default", "reset-model") {
                            form.chooseModel(connection, agent.id, choices.choice, ModelChoice())
                        }
                    for (error in form.input.attachmentErrors) MessageLine(revealHidden(error).text)
                    problem?.let { MessageLine(it) }
                    warning?.let { MessageLine(it) }
                    form.failure?.let { MessageLine(it) }
                    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().testTag("starting"))
                }
                SuggestionList(form.input)
                Row(
                    Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                    Arrangement.spacedBy(8.dp),
                ) {
                    ProjectChip(list, choices.project, !held, form::chooseProject)
                    ConnectionChip(connections, machine, enabled = !held) { id ->
                        connections.find { it.entry.id == id }?.let(choose)
                    }
                }
                MessageBox(
                    form.input,
                    "Describe a task or ask a question",
                    room,
                    enabled = !busy,
                    attachable = agent?.files == true || agent?.images == true,
                    readOnly = form.dictating,
                    busy = held,
                ) {
                    if (connection != null && "dictation" in connection.features)
                        Dictate(form, connection)
                    SendButton("Start", "start", disabled) {
                        if (connection != null) form.start(connection, choices)
                    }
                }
                AgentLine(
                    AgentChoices(
                        sessions.models,
                        connection.takeIf { read is SessionResult.Success },
                        agent,
                        agent?.id,
                        choices.choice,
                        choices.mode?.wire,
                        busy = held,
                        modeBusy = held,
                        failure = null,
                        chooseModel = {
                            if (connection != null && agent != null)
                                form.chooseModel(connection, agent.id, choices.choice, it)
                        },
                        chooseMode = { if (agent != null) form.chooseMode(agent, it) },
                        agents = agents.cached,
                        starting = true,
                        chooseAgent = form::chooseAgent,
                    )
                )
            }
        }
    }
}

@Composable
private fun ProjectChip(
    list: ProjectList,
    current: ProjectChoice?,
    enabled: Boolean,
    choose: (String) -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val projects = list.projects.filter { it.id != null }
    Chip(
        current?.name ?: "Project",
        "new-project",
        label = "Project: ${current?.name ?: "none"}",
        icon = { Icon(LineIcons.folder, contentDescription = null, Modifier.size(16.dp)) },
        opens = true,
        enabled = enabled && projects.isNotEmpty() && (projects.size > 1 || current == null),
    ) {
        open = true
    }
    if (open && enabled)
        Sheet("Project", { open = false }) {
            LazyColumn(
                Modifier.weight(1f, fill = false).selectableGroup().testTag("new-project-options"),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(projects, { checkNotNull(it.id) }) { project ->
                    Option(
                        project.name,
                        "new-project-${project.id}",
                        selected = project.id == current?.id,
                    ) {
                        open = false
                        choose(checkNotNull(project.id))
                    }
                }
            }
        }
}
