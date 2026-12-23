package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.input.key.key
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.SetupAction
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** A project by its name, with the connections that have it. */
internal class StartProject(val name: String, val places: List<Pair<Machine, String>>)

/** Projects of the same name on several connections are one, and the first connection leads. */
internal fun startProjects(all: List<Pair<Machine, DirectorySnapshot>>): List<StartProject> =
    all.flatMap { (machine, directory) ->
            directory
                .projectList(null)
                .projects
                .filter { it.id != null }
                .groupBy { it.name }
                .flatMap { (name, same) ->
                    same.mapIndexed { index, project ->
                        (name to index) to (machine to checkNotNull(project.id))
                    }
                }
        }
        .groupBy({ it.first }) { it.second }
        .map { (key, places) -> StartProject(key.first, places) }
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })

internal class StartActions(
    /** Moves to another connection, and to the project there when one is named. */
    val move: (Machine, project: String?) -> Unit,
    val addProject: () -> Unit,
    val addFromGitHub: () -> Unit,
    val started: () -> Unit,
    val close: () -> Unit,
    val open: () -> Unit,
)

/** The agent that takes the least to get ready, and the way to its page. */
@Composable
private fun StoppedAgent(machine: Machine, agents: List<Agent>) {
    val agent =
        agents.find { it.state == AgentState.SIGNED_OUT && it.offers(SetupAction.SIGN_IN) }
            ?: agents.firstOrNull()
            ?: return
    val name = agent.displayName.marked()
    agent.message?.let { Text(it.oneLine()) }
    val open = LocalOpenAgent.current ?: return
    val signsIn = agent.state == AgentState.SIGNED_OUT && agent.offers(SetupAction.SIGN_IN)
    Action(
        if (signsIn) "Sign in to $name" else "Set up $name",
        "start-agent-setup",
        look = Look.FILLED,
    ) {
        open(machine.entry.id, agent.id)
    }
}

/** [room] is the available height. The [wide] pane keeps its options visible between edits. */
@Composable
internal fun StartComposer(
    machine: Machine,
    sessions: MachineSessions,
    connections: List<Machine>,
    room: Dp,
    actions: StartActions,
    opened: Boolean,
    wide: Boolean,
) {
    val form = sessions.newSession
    val connection = machine.state() as? Connected
    val directory = machine.directory()
    val list = remember(directory) { directory.projectList(null) }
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
    val blocked =
        when {
            busy -> "Starting the session."
            offline != null -> offline
            choices.project == null -> "Choose a project."
            !form.worktree.ready ->
                if (form.worktree.known) "Choose where to work."
                else "Checking where the session can work."
            read == null -> "Loading agents."
            read is SessionResult.Failure -> read.message
            agent == null -> "No agent can run"
            choices.modeProblem != null -> choices.modeProblem
            form.unavailable -> "Choose a model and thinking level that the agent offers."
            !choices.choice.offeredBy(connection?.let { sessions.models.offered(it, agent.id) }) ->
                "Waiting for the model list."
            form.waiting.files.isNotEmpty() -> "Shared files wait to be attached."
            warning != null -> warning
            problem != null -> problem
            else -> null
        }
    val disabled = blocked ?: "Enter a message.".takeIf { !draft.sendable }
    fun begin(sent: StartChoices): Boolean {
        val began = connection != null && form.start(connection, sent)
        if (began && form.shown) actions.started()
        return began
    }
    fun start(sent: StartChoices) {
        begin(sent)
    }
    fun beginWritten(): Boolean {
        val now = sessions.link.directory.snapshot.value
        return begin(form.choices(now, now.projectList(null)))
    }
    val dictation = connection?.takeIf { "dictation" in it.features }
    val talk = rememberTalk(form) { beginWritten() }
    val talking = form.conversation != null
    val listening = form.dictating && !talking
    val empty = draft.text.isBlank() && draft.chips.isEmpty() && draft.attempted == null
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val options = opened || wide
    val close = {
        manager.clearFocus()
        actions.close()
    }
    LaunchedEffect(focus, form, opened) {
        if (opened) focus.requestFocus()
    }
    BackHandler(enabled = opened) {
        if (form.input.suggestions != null) form.input.dismiss() else close()
    }
    val agentChoices =
        AgentChoices(
            sessions.models,
            connection.takeIf { agents.listed(it) != null },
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
            modeMissing = choices.modeProblem != null,
            stars = sessions.stars.on(connection),
            chooseOther = { form.chooseModelOf(it.agent, it.model) },
            preferences = sessions.agentPreferences.current,
        )
    val permitting = rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceBright)
            .then(if (options) Modifier.testTag("start-composer") else Modifier)
    ) {
        if (options) {
            Notices(room) {
                DictationNotes(form)
                offline?.let { MessageLine(it) }
                if (connection != null && read == null)
                    LinearProgressIndicator(Modifier.fillMaxWidth().testTag("loading-agents"))
                if (connection != null) AgentFailures(sessions, connection, agent)
                if (connection != null && read is SessionResult.Success && agent == null) {
                    MessageLine("No agent can run")
                    StoppedAgent(machine, read.value)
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
                WaitingLines(form, connection != null && read != null, agent)
                for (error in form.input.attachmentErrors) MessageLine(revealHidden(error).text)
                problem?.let { MessageLine(it) }
                if (!busy) choices.modeProblem?.let { MessageLine(it) }
                warning?.let { MessageLine(it) }
                form.failure?.let { MessageLine(it) }
                if (form.fetchFailed && !busy && connection != null)
                    Chip("Start without fetching", "start-unfetched", enabled = disabled == null) {
                        form.worktree.skipFetch()
                        start(form.choices(directory, list))
                    }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().testTag("starting"))
            }
            SuggestionList(form.input)
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                ProjectChip(machine, connections, choices.project, !held, actions)
                ConnectionChip(connections, machine, enabled = !held) { id ->
                    connections
                        .find { it.entry.id == id }
                        ?.let { actions.move(it, choices.project?.name) }
                }
                if (choices.project != null) PlaceChip(form.worktree, !held)
            }
        } else form.failure?.let { MessageLine(it) }
        form.conversation?.let { ConversationBar(it) }
        MessageBox(
            form,
            START,
            room,
            enabled = !busy || !options,
            attachable = agent?.files == true || agent?.images == true,
            open = opened,
            activate = actions.open.takeUnless { opened },
            launcher = !options,
            dictate = dictation,
            busy = busy,
            focus = focus,
            left = close,
            permissions = agentChoices.permissions { permitting.value = true },
            middle = {
                ModelButton(agentChoices, form.modelSheet)
            },
        ) {
            val sendEnd =
                EndAction(
                    EndLook.SEND,
                    "Start",
                    "start",
                    disabled =
                        when {
                            form.sendsWhenWritten -> "Writing the last words, then starting."
                            listening -> blocked
                            else -> disabled
                        },
                    effect = "end dictation and start the session".takeIf { listening },
                    working = busy || form.sendsWhenWritten,
                ) {
                    when {
                        form.dictating -> sessions.dictation.finishAndSend(form) { beginWritten() }
                        options -> start(choices)
                        else -> actions.open()
                    }
                }
            when {
                talking && form.dictating -> Unit
                talking || busy || listening || !empty || dictation == null -> EndButton(sendEnd)
                else ->
                    EndButton(
                        EndAction(
                            EndLook.VOICE,
                            "Voice conversation",
                            "talk",
                            disabled =
                                if (sessions.dictation.busy) "Another dictation is running."
                                else blocked.takeIf { options },
                        ) {
                            if (!options) actions.open()
                            if (form.place != null) talk()
                        }
                    )
            }
        }
    }
    if (permitting.value) PermissionSheet(agentChoices) { permitting.value = false }
}

internal const val START = "Start a session"

@Composable
private fun ProjectChip(
    machine: Machine,
    connections: List<Machine>,
    current: ProjectChoice?,
    enabled: Boolean,
    actions: StartActions,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    Chip(
        current?.name ?: "Project",
        "new-project",
        label = "Project: ${current?.name ?: "none"}",
        icon = {
            if (current == null)
                Icon(LineIcons.folder, contentDescription = null, Modifier.size(16.dp))
            else ProjectMark(machine.sessions, current.id, current.name, size = 20.dp)
        },
        opens = true,
        enabled = enabled,
    ) {
        open = true
    }
    if (open && enabled)
        ProjectSheet(
            startProjects(
                connections
                    .map { key(it.entry.id) { it to it.directory() } }
                    .sortedBy { it.first !== machine }
            ),
            machine,
            current?.id,
            connections.size > 1,
            actions,
        ) {
            open = false
        }
}

@Composable
private fun ProjectSheet(
    projects: List<StartProject>,
    machine: Machine,
    current: String?,
    several: Boolean,
    actions: StartActions,
    close: () -> Unit,
) {
    val search = rememberTextFieldState()
    val query = search.text.trim()
    val found = projects.filter { it.name.contains(query, ignoreCase = true) }
    Sheet("Project", close, tall = projects.size > LONG_LIST) {
        if (projects.size > LONG_LIST) SheetSearch(search, "Search projects", "project-search")
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("new-project-options"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            items(found, { "${it.places.first().first.entry.id}/${it.places.first().second}" }) {
                project ->
                val here = project.places.find { it.first === machine }
                val (target, id) = here ?: project.places.first()
                Option(
                    project.name,
                    "new-project-$id",
                    selected = here != null && id == current,
                    detail = project.places.joinToString { it.first.name }.takeIf { several },
                    icon = { ProjectMark(target.sessions, id, project.name) },
                ) {
                    close()
                    if (here != null) machine.sessions?.newSession?.chooseProject(id)
                    else actions.move(target, project.name)
                }
            }
            item {
                NavRow("Add a project", "new-project-add", LineIcons.plus) {
                    close()
                    actions.addProject()
                }
                NavRow("From GitHub", "new-project-github", LineIcons.gitBranch) {
                    close()
                    actions.addFromGitHub()
                }
            }
        }
    }
}

private const val LONG_LIST = 6

/** What was sent, until the session exists and its conversation can open. */
@Composable
internal fun StartingPane(machine: Machine, sessions: MachineSessions, back: () -> Unit) {
    val pending = sessions.newSession.pending
    Page(
        "New session",
        back,
        Modifier.testTag("starting-pane"),
        detail = { PlaceLine(machine.name, pending?.project?.name) },
    ) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            Arrangement.spacedBy(20.dp),
        ) {
            if (pending != null) {
                if (pending.draft.text.isNotBlank()) UserText(ItemContent.User(pending.draft.text))
                for (chip in pending.draft.chips) Text(
                    chip.name,
                    Modifier.align(Alignment.End),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Row(
                Modifier.semantics(mergeDescendants = true) {
                    liveRegion = LiveRegionMode.Polite
                },
                Arrangement.spacedBy(10.dp),
                Alignment.CenterVertically,
            ) {
                RunningMark()
                Text(
                    if (pending?.base != null) "Creating the worktree" else "Starting",
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}
