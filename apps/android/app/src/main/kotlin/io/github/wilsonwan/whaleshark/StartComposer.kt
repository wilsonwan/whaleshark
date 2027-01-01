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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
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
import io.github.wilsonwan.whaleshark.protocol.CLI_CONVERSATIONS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_AGENTS
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MODEL_COMPARISON
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.SetupAction
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal class StartActions(
    val continueCli: (String?) -> Unit,
    /** Moves to another connection, and to the project with that id there. */
    val move: (Machine, project: String?) -> Unit,
    val addProject: () -> Unit,
    val started: () -> Unit,
    val close: () -> Unit,
    val open: () -> Unit,
    val expand: () -> Unit,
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
    share: Float,
) {
    val form = sessions.newSession
    val state = machine.state()
    val connection = state as? Connected
    val directory = machine.directory()
    val list = remember(directory) { directory.projectList(null, forNewSession = true) }
    val archived = form.archived(directory)
    val agents = sessions.agents
    val read = agents.current(connection)
    val choices = form.choices(directory, list)
    val incoming = sessions.clones.incoming
    val busy = form.pending != null || incoming?.waiting != null
    val held = busy || form.dictating
    val draft = choices.draft
    val problem = choices.attachmentProblem
    val warning = draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)
    val offline = offline(machine.name, state)
    val agent = choices.agent
    val secretProblem = form.input.secretProblem()
    val agentFolderId = choices.project?.id
    val agentFolder = agentFolderId?.let(directory::project)
    val agentPreferences = sessions.folderPreferences(agentFolder)
    val eligible = offeredAgents(agents.cached, agentPreferences, null)
    val allOff =
        agentFolder != null &&
            connection?.features?.contains(FOLDER_AGENTS) == true &&
            agents.cached.isNotEmpty() &&
            eligible.isEmpty()
    val enableAgent = "Enable an agent for this folder before sending."
    val blocked =
        form.comparison.problem(connection, choices)
            ?: when {
                busy -> "Starting the session."
                secretProblem != null -> secretProblem
                offline != null -> offline.text
                incoming != null && !incoming.accepts -> "Wait for the folder before sending."
                archived -> ARCHIVED_DRAFT
                incoming == null && choices.project == null -> "Choose a folder."
                incoming == null && choices.project?.id != NO_FOLDER && !form.worktree.ready ->
                    if (form.worktree.known) "Choose where to work."
                    else "Checking where the session can work."
                read == null -> "Loading agents."
                read is SessionResult.Failure -> read.message
                allOff -> enableAgent
                agent == null -> "No agent can run"
                choices.modeProblem != null -> choices.modeProblem
                form.unavailable -> "Choose a model and thinking level that the agent offers."
                !choices.choice.offeredBy(
                    connection?.let { sessions.models.offered(it, agent.id) }
                ) -> "Waiting for the model list."
                form.waiting.files.isNotEmpty() -> "Shared files wait to be attached."
                warning != null -> warning
                problem != null -> problem
                else -> null
            }
    val disabled = blocked ?: "Enter a message.".takeIf { !draft.sendable }
    val directories = connections.map { key(it.entry.id) { it.entry.id to it.directory() } }
    val joinedProject =
        remember(directories, machine.entry.id, choices.project?.id) {
            choices.project?.id?.let { project ->
                joinProjects(directories).forNewSessions().find {
                    it.on(machine.entry.id)?.id == project
                }
            }
        }
    val linked = LocalHub.current?.linked
    val picture = linked?.picture?.collectAsState()?.value
    val ready = connections.mapNotNull { other ->
        key(other.entry.id) {
            val activity = other.sessions?.link?.directory?.activity?.collectAsState()?.value
            val connected = other.state() is Connected
            other.sessions?.takeIf { connected && activity?.current == true }
        }
    }
    val automatic =
        if (linked == null || picture?.states.isNullOrEmpty() || !form.mayShare(choices)) null
        else
            AutomaticStart.forFolder(sessions, joinedProject, ready) { linked.picture.value.states }
    val mayChoose = automatic != null
    val enabled = directory.settings()?.prepareWorktrees
    DisposableEffect(form) { onDispose { form.releasePreparation() } }
    LaunchedEffect(
        form,
        connection,
        choices.project?.id,
        choices.base,
        draft.text.isNotBlank(),
        enabled,
        mayChoose,
        form.named,
        archived,
        busy,
        form.worktree.ready,
    ) {
        form.prepare(mayChoose)
    }
    fun begin(sent: StartChoices, withoutFetch: Boolean = false): Boolean {
        if (incoming != null)
            return connection != null &&
                sessions.clones.incoming === incoming &&
                incoming.send(sent)
        val began = connection != null && form.start(connection, sent, automatic, withoutFetch)
        if (began && form.shown && form.comparison.rows == null) actions.started()
        return began
    }
    fun start(sent: StartChoices) {
        begin(sent)
    }
    fun beginWritten(): Boolean {
        val now = sessions.link.directory.snapshot.value
        return begin(form.choices(now, now.projectList(null, forNewSession = true)))
    }
    val dictation = connection?.takeIf { form.machine.dictation.available(it) }
    val talk = rememberTalk(form) { beginWritten() }
    val talking = form.conversation != null
    val listening = form.dictating && !talking
    val empty = draft.text.isBlank() && draft.chips.isEmpty() && draft.attempted == null
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val options = opened || wide
    var withoutKeyboard by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(opened, form.input.focused) {
        if (!opened || form.input.focused) withoutKeyboard = false
    }
    val close = {
        manager.clearFocus()
        actions.close()
    }
    LaunchedEffect(focus, form, opened, incoming?.id) {
        if (opened && (!withoutKeyboard || incoming != null)) focus.requestFocus()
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
            agents = eligible,
            starting = true,
            comparison =
                form.comparison.takeIf { MODEL_COMPARISON in connection?.features.orEmpty() },
            customTarget =
                choices.project?.id?.takeUnless { it == NO_FOLDER }?.let { FileTarget.Project(it) },
            customId = choices.copilotAgent,
            chooseCustom = { id -> choices.project?.id?.let { form.chooseCopilot(it, id) } },
            acp = form.acpControls(agent, connection),
            modeMissing = choices.modeProblem != null,
            stars = sessions.stars.on(connection),
            chooseOther = { form.chooseModelOf(it.agent, it.model) },
            preferences = agentPreferences,
        )
    ComposerActions(form.input, agentChoices, form.modelSheet)
    Column(
        Modifier.fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceBright)
            .then(if (options) Modifier.testTag("start-composer") else Modifier)
    ) {
        if (options || share > 0f) {
            Column(Modifier.reveal(if (wide) 1f else share)) {
                Notices(room) {
                    DictationNotes(form)
                    ComparisonNotices(form.comparison, connection, choices, held, actions.started)
                    offline?.let { OfflineLine(it) }
                    if (!busy && archived) MessageLine(ARCHIVED_DRAFT)
                    if (connection != null && read == null)
                        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("loading-agents"))
                    if (connection != null) AgentFailures(sessions, connection, agent)
                    if (connection != null && read is SessionResult.Success && agent == null) {
                        if (allOff) {
                            MessageLine(enableAgent)
                            ChooseFolderAgents(
                                sessions,
                                agentFolderId,
                                agentFolder.startAgent?.agent,
                            )
                        } else {
                            MessageLine("No agent can run")
                            StoppedAgent(machine, eligible)
                        }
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
                    WaitingLines(form, connection != null && read != null)
                    for (error in form.input.attachmentErrors) MessageLine(revealHidden(error).text)
                    problem?.let { MessageLine(it) }
                    if (!busy) choices.modeProblem?.let { MessageLine(it) }
                    warning?.let { MessageLine(it) }
                    form.failure?.let { MessageLine(it) }
                    if (
                        form.fetchFailed &&
                            form.comparison.rows == null &&
                            !busy &&
                            connection != null
                    )
                        Chip(
                            "Start without fetching",
                            "start-unfetched",
                            enabled = disabled == null,
                        ) {
                            form.worktree.skipFetch()
                            begin(form.choices(directory, list), withoutFetch = true)
                        }
                    if (form.pending != null)
                        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("starting"))
                }
                Row(
                    Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
                    Arrangement.spacedBy(8.dp),
                ) {
                    if (incoming != null)
                        Text(incoming.name.marked(), Modifier.testTag("incoming-folder"))
                    ProjectChip(machine, connections, choices.project, !held, actions)
                    ConnectionChip(
                        connections,
                        machine.takeIf { automatic == null || form.named },
                        enabled = !held,
                        showUse = true,
                        automatic = automatic?.let { { form.nameComputer(false) } },
                    ) { id ->
                        if (id == machine.entry.id) form.nameComputer(true)
                        else
                            connections
                                .find { it.entry.id == id }
                                ?.let {
                                    actions.move(it, joinedProject?.on(id)?.id)
                                    it.sessions?.newSession?.nameComputer(true)
                                }
                    }
                    if (
                        incoming == null &&
                            choices.project != null &&
                            choices.project.id != NO_FOLDER
                    )
                        PlaceChip(form.worktree, !held)
                }
            }
        } else {
            for (error in form.input.attachmentErrors) MessageLine(revealHidden(error).text)
            form.failure?.let { MessageLine(it) }
        }
        form.conversation?.let { ConversationBar(it) }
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
        MessageBox(
            form,
            START,
            room,
            enabled = !busy || !options,
            attachable = agent?.files == true || agent?.images == true,
            folder =
                choices.project
                    ?.id
                    ?.takeUnless { it == NO_FOLDER || form.worktree.worktree }
                    ?.let { directory.project(it)?.path },
            open = opened,
            activate = actions.open.takeUnless { opened },
            launcher = !options,
            dictate = dictation,
            busy = busy,
            onReturn = sendEnd::sendOnReturn,
            focus = focus,
            left = close,
            share = share,
            expand = {
                if (!opened) {
                    withoutKeyboard = true
                    actions.expand()
                }
            },
            middle = {
                ModelButton(agentChoices, form.modelSheet, share = it)
            },
        ) {
            when {
                talking && form.dictating -> Unit
                form.comparison.rows != null ||
                    incoming != null ||
                    talking ||
                    busy ||
                    listening ||
                    !empty ||
                    dictation == null -> EndButton(sendEnd)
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
        if (options && incoming != null)
            CloneStrip(sessions, incoming, connection, directory) { focus.requestFocus() }
        if (
            options &&
                incoming == null &&
                !held &&
                CLI_CONVERSATIONS in connection?.features.orEmpty()
        ) {
            val folder =
                choices.project
                    ?.id
                    ?.takeUnless { it == NO_FOLDER }
                    ?.let { directory.project(it)?.path }
            QuietAction(CLI_TITLE, "continue-cli") { actions.continueCli(folder) }
        }
    }
}

internal const val START = "Start a session"
internal const val ARCHIVED_DRAFT =
    "This folder is archived. Choose another folder or bring this one back before sending."

@Composable
private fun ProjectChip(
    machine: Machine,
    connections: List<Machine>,
    current: ProjectChoice?,
    enabled: Boolean,
    actions: StartActions,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val cloning = machine.sessions?.clones?.incoming != null
    Chip(
        if (cloning) "Change folder" else current?.name ?: "Folder",
        "new-project",
        label = if (cloning) "Change folder" else "Folder: ${current?.name ?: "none"}",
        icon = {
            if (current == null || current.id == NO_FOLDER)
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
            orderedProjects(
                    connections,
                    connections
                        .sortedBy { it !== machine }
                        .map { key(it.entry.id) { it.entry.id to it.directory() } },
                )
                .forNewSessions(),
            machine,
            connections.sortedBy { it !== machine },
            current?.id,
            actions,
        ) {
            open = false
        }
}

@Composable
private fun ProjectSheet(
    projects: List<JoinedProject>,
    machine: Machine,
    connections: List<Machine>,
    current: String?,
    actions: StartActions,
    close: () -> Unit,
) {
    val search = rememberTextFieldState()
    val query = search.text.trim()
    val found = projects.filter { it.name.contains(query, ignoreCase = true) }
    Sheet("Folder", close, tall = projects.size > LONG_LIST) {
        if (projects.size > LONG_LIST) SheetSearch(search, "Search folders", "project-search")
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("new-project-options"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            items(found, { it.id }) { project ->
                val on = connections.filter { project.on(it.entry.id) != null }
                val target = on.find { it === machine } ?: on.first()
                val id = checkNotNull(project.on(target.entry.id)).id
                Option(
                    project.name,
                    "new-project-$id",
                    selected = target === machine && id == current,
                    detail = on.joinToString { it.name }.takeIf { connections.size > 1 },
                    icon = { ProjectMark(target.sessions, id, project.name) },
                ) {
                    close()
                    if (target === machine) machine.sessions?.newSession?.chooseProject(id)
                    else actions.move(target, id)
                }
            }
            item {
                NavRow("Add a folder", "new-project-add", LineIcons.plus) {
                    close()
                    actions.addProject()
                }
            }
            if (
                machine.sessions?.connection?.features?.contains(NO_FOLDER) == true &&
                    "No folder".contains(query, ignoreCase = true)
            )
                item {
                    Option("No folder", "new-project-none", selected = current == NO_FOLDER) {
                        close()
                        machine.sessions.newSession.chooseProject(NO_FOLDER)
                    }
                }
        }
    }
}

private const val LONG_LIST = 6

/** What was sent, until the session exists and its conversation can open. */
@Composable
internal fun StartingPane(machine: Machine, sessions: MachineSessions, back: () -> Unit) {
    val form = sessions.newSession
    val pending = form.pending
    Page(
        "New session",
        back,
        Modifier.testTag("starting-pane"),
        detail = { PlaceLine(form.startingOn?.name ?: machine.name, pending?.project?.name) },
    ) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            Arrangement.spacedBy(20.dp),
        ) {
            Row(
                Modifier.semantics(mergeDescendants = true) {
                    liveRegion = LiveRegionMode.Polite
                },
                Arrangement.spacedBy(10.dp),
                Alignment.CenterVertically,
            ) {
                RunningMark()
                Text(
                    form.choosing
                        ?: if (pending?.base != null) "Creating the worktree" else "Starting",
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            if (form.choosing != null)
                Action("Stop waiting", "stop-waiting", onClick = form::stopWaiting)
            if (pending != null) {
                if (pending.draft.text.isNotBlank()) UserText(ItemContent.User(pending.draft.text))
                for (chip in pending.draft.chips) Text(
                    chip.name,
                    Modifier.align(Alignment.End),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}
