package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Makes a project on one of the [sources], and begins it at once. */
@Composable
internal fun NewMission(
    sources: List<HomeSource>,
    back: (() -> Unit)?,
    started: (connection: String, id: String) -> Unit,
) {
    val able = sources.filter { it.takesMissions }
    val draft = retain { MissionDraft(originalComputer = able.firstOrNull()?.id) }
    val source = sources.find { it.id == draft.computer }
    val sessions = source?.takeIf { it.takesMissions || it.connected == null }?.sessions
    fun move(id: String) {
        draft.computer = id
        draft.folders = emptyList()
        draft.coordinator = null
        draft.worker = null
        draft.mode = null
    }
    val goBack = missionBack(draft, back, sessions?.missions?.starting == true)
    if (sessions == null) {
        Page("New project", goBack) {
            if (able.isNotEmpty()) ComputerRow(source, able, true, ::move)
            if (source != null) Box(missionSide) { ConnectionStatus(source.state) }
            else for (one in sources) Box(missionSide) { ConnectionStatus(one.state) }
        }
        return
    }
    val book = sessions.missions
    DisposableEffect(book) { onDispose(book::forgetStart) }
    MissionForm(
        "New project",
        "Start",
        source,
        sessions,
        draft,
        goBack,
        busy = book.starting,
        failure = book.startProblem,
        computers = able.takeIf { list -> list.any { it.id != source.id } }.orEmpty(),
        move = ::move,
    ) { plan ->
        book.start(plan) { started(source.id, it.id) }
    }
}

/** Changes the title, the goal and how the sessions of the project [id] work. */
@Composable
internal fun ChangeMission(source: HomeSource, id: String, close: () -> Unit) {
    val sessions = source.sessions
    val desk = sessions?.missions?.desk(id)
    if (sessions != null) DisposableEffect(sessions, id) { onDispose(sessions.missions.open(id)) }
    val plan = desk?.detail?.mission?.plan
    if (sessions == null || desk == null || plan == null) {
        Page("Change the project", close) { Box(missionSide) { ConnectionStatus(source.state) } }
        return
    }
    val draft = retain(id) { MissionDraft(plan) }
    MissionForm(
        "Change the project",
        "Save",
        source,
        sessions,
        draft,
        missionBack(draft, close, desk.busy),
        desk.busy,
        desk.problem,
    ) { next ->
        val call = Missions.change(id, checkNotNull(draft.before), next)
        if (call == null) close() else desk.act(call) { close() }
    }
}

@Composable
private fun missionBack(draft: MissionDraft, back: (() -> Unit)?, busy: Boolean): (() -> Unit)? {
    if (back == null) return null
    var discarding by remember { mutableStateOf(false) }
    BackHandler(draft.changed && !busy) { discarding = true }
    if (discarding)
        Confirm(
            if (draft.before == null) "Discard this new project?" else "Discard your changes?",
            "Discard",
            { discarding = false },
        ) {
            discarding = false
            back()
        }
    return { if (draft.changed) discarding = true else back() }
}

@Composable
private fun MissionForm(
    title: String,
    action: String,
    source: HomeSource,
    sessions: MachineSessions,
    draft: MissionDraft,
    back: (() -> Unit)?,
    busy: Boolean,
    failure: String?,
    computers: List<HomeSource> = emptyList(),
    move: (String) -> Unit = {},
    send: (MissionPlan) -> Unit,
) {
    val directory = source.directory
    val connection = source.connected
    val projects = directory.orderedChoices(connection).filter { it.id != null }
    val folders = draft.folders.ifEmpty { projects.singleOrNull()?.id?.let(::listOf).orEmpty() }
    val settings =
        directory.entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings
    val start =
        sessions.startingAgent(settings, folders.firstOrNull()?.let(directory::project))?.let {
            (agent, choice) ->
            choice.asMissionAgent(agent.id)
        }
    LaunchedEffect(connection) { connection?.let(sessions.agents::refresh) }
    var problem by remember(draft) { mutableStateOf<MissionProblem?>(null) }
    val enabled = !busy
    fun submit() {
        val none = MissionAgent("")
        val plan = draft.plan(start ?: none, start ?: none, folders)
        val preferred =
            folders.firstOrNull()?.let(directory::project)?.startMode
                ?: settings?.defaultPermissionMode
        val found =
            missionProblem(plan, draft.before, preferred) { id ->
                sessions.agents.cached.find { it.id == id }
            }
        problem = found
        if (found?.field?.folded == true) draft.showsMore = true
        if (found == null) send(plan)
    }
    fun wrong(field: MissionField) = problem?.field == field
    Page(
        title,
        back,
        bottom = {
            Column(missionSide.fillMaxWidth().padding(vertical = 8.dp)) {
                val message = problem?.message ?: failure
                if (connection == null) ConnectionStatus(source.state)
                else if (message != null)
                    Box(Modifier.testTag("project-form-problem")) { MessageLine(message) }
                Action(
                    action,
                    "project-send",
                    Modifier.fillMaxWidth(),
                    enabled = connection != null && enabled,
                    look = Look.FILLED,
                    onClick = ::submit,
                )
            }
        },
    ) {
        Column(
            Modifier.weight(1f)
                .testTag("project-form")
                .verticalScroll(rememberScrollState())
                .padding(top = 12.dp, bottom = 16.dp)
        ) {
            Row(missionSide, Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    draft.icon,
                    { draft.icon = it.trim() },
                    Modifier.width(72.dp).testTag("project-icon").semantics {
                        contentDescription = "Icon"
                    },
                    enabled = enabled,
                    placeholder = { Text("🌱") },
                    isError = wrong(MissionField.ICON),
                    singleLine = true,
                )
                OutlinedTextField(
                    draft.title,
                    { draft.title = it },
                    Modifier.weight(1f).testTag("project-title"),
                    enabled = enabled,
                    placeholder = { Text("Title") },
                    isError = wrong(MissionField.TITLE),
                    keyboardOptions = sentences,
                    singleLine = true,
                )
            }
            OutlinedTextField(
                draft.goal,
                { draft.goal = it },
                missionSide.fillMaxWidth().padding(top = 8.dp).testTag("project-goal").semantics {
                    contentDescription = "Goal"
                },
                enabled = enabled,
                placeholder = { Text("What is true when it is done?") },
                isError = wrong(MissionField.GOAL),
                keyboardOptions = sentences,
                minLines = 3,
            )
            if (computers.isNotEmpty()) ComputerRow(source, computers, enabled, move)
            Folders(sessions, projects, folders, enabled) { draft.folders = it }
            NavRow(
                "Models, limits and rules",
                "project-more",
                trailing = {
                    RowEnd(if (draft.showsMore) LineIcons.chevronDown else LineIcons.chevronRight)
                },
            ) {
                draft.showsMore = !draft.showsMore
            }
            if (draft.showsMore) MissionMore(source, sessions, draft, start, enabled)
        }
    }
}

private val sentences = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences)

@Composable
private fun ComputerRow(
    source: HomeSource?,
    computers: List<HomeSource>,
    enabled: Boolean,
    move: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    NavRow("Computer", "project-computer", value = source?.name, enabled = enabled) { open = true }
    if (open)
        Picks("Computer", { open = false }) {
            for (other in computers) Option(
                other.name,
                "project-on-${other.id}",
                selected = other.id == source?.id,
            ) {
                open = false
                if (other.id != source?.id) move(other.id)
            }
        }
}

@Composable
private fun Picks(title: String, close: () -> Unit, options: @Composable () -> Unit) =
    Sheet(title, close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .selectableGroup()
                .padding(vertical = 8.dp)
        ) {
            options()
        }
    }

@Composable
private fun Folders(
    sessions: MachineSessions,
    projects: List<ProjectChoice>,
    folders: List<String>,
    enabled: Boolean,
    change: (List<String>) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val left = projects.filter { it.id !in folders }
    for (id in folders) {
        val name = projects.find { it.id == id }?.name?.oneLine() ?: "Unknown folder"
        Row(
            missionSide.fillMaxWidth().heightIn(min = 56.dp).testTag("project-folder-$id"),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            ProjectMark(sessions, id, name)
            Text(name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
            IconAction(LineIcons.x, "Take out $name", "project-folder-out-$id", enabled = enabled) {
                change(folders - id)
            }
        }
    }
    if (left.isNotEmpty())
        NavRow(
            if (folders.isEmpty()) "Choose a folder" else "Add another folder",
            "project-folder-add",
            LineIcons.folderPlus,
            enabled = enabled,
        ) {
            open = true
        }
    else if (folders.isEmpty()) Caption("This computer has no folder yet.", missionSide)
    if (open)
        Picks("Folder", { open = false }) {
            for (project in left) Option(
                project.name,
                "project-in-${project.id}",
                selected = false,
                icon = { ProjectMark(sessions, project.id, project.name) },
            ) {
                open = false
                change(folders + checkNotNull(project.id))
            }
        }
}

/** What has good defaults. Who coordinates and the permissions are chosen only once. */
@Composable
private fun MissionMore(
    source: HomeSource,
    sessions: MachineSessions,
    draft: MissionDraft,
    start: MissionAgent?,
    enabled: Boolean,
) {
    val fresh = draft.before == null
    val agent = sessions.agents.cached.find { it.id == (draft.coordinator ?: start)?.agent }
    if (fresh)
        AgentRow(
            "Model of the coordinator",
            "project-coordinator",
            source,
            sessions,
            draft.coordinator ?: start,
            enabled,
            detail =
                if (agent?.tools == true && (agent.id == "grok" || agent.id == "copilot"))
                    "Project tools are available once the agent confirms its permissions."
                else null,
        ) {
            draft.coordinator = it.takeUnless { it == start }
        }
    AgentRow(
        "Model of its sessions",
        "project-worker",
        source,
        sessions,
        draft.worker ?: start,
        enabled,
    ) {
        draft.worker = it.takeUnless { fresh && it == start }
    }
    Stepper("Sessions at once", draft.maxSessions, 1..MissionLimits.SESSIONS, enabled) {
        draft.maxSessions = it
    }
    SwitchRow(
        "Has no end",
        "project-endless",
        draft.endless,
        "It goes on until you archive it",
        enabled,
    ) {
        draft.endless = it
    }
    if (!fresh) return
    var open by remember { mutableStateOf(false) }
    NavRow(
        "Permissions",
        "project-permissions",
        "No session of it may do more",
        draft.mode?.wire?.modeName() ?: "Default",
        enabled,
    ) {
        open = true
    }
    if (open)
        Picks("Permissions", { open = false }) {
            Option("Default", "project-mode-default", selected = draft.mode == null) {
                open = false
                draft.mode = null
            }
            for (offer in agent?.offers().orEmpty()) Option(
                offer.mode.wire.modeName(),
                "project-mode-${offer.mode.wire}",
                selected = draft.mode == offer.mode,
                icon = { ModeIcon(offer.mode.wire) },
            ) {
                open = false
                draft.mode = offer.mode
            }
        }
    FormText(
        "Rules",
        "project-rules",
        draft.rules,
        wrong = draft.rules.codePointCount(0, draft.rules.length) > MissionLimits.RULES,
        enabled = enabled,
        lines = 4,
    ) {
        draft.rules = it
    }
}

@Composable
private fun Stepper(
    title: String,
    value: Int,
    range: IntRange,
    enabled: Boolean,
    change: (Int) -> Unit,
) =
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 20.dp, end = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        IconAction(
            LineIcons.chevronLeft,
            "Fewer",
            "project-sessions-fewer",
            enabled = enabled && value > range.first,
        ) {
            change(value - 1)
        }
        Text(
            "$value",
            Modifier.widthIn(min = 24.dp).testTag("project-sessions").semantics {
                stateDescription = title
                liveRegion = LiveRegionMode.Polite
            },
            style = MaterialTheme.typography.bodyLarge,
        )
        IconAction(
            LineIcons.chevronRight,
            "More",
            "project-sessions-more",
            enabled = enabled && value < range.last,
        ) {
            change(value + 1)
        }
    }

/** A null model is the default, which has no level of its own. */
private fun ModelChoice.asMissionAgent(agent: String) =
    MissionAgent(agent, model, level.takeIf { model != null })

@Composable
private fun AgentRow(
    title: String,
    tag: String,
    source: HomeSource,
    sessions: MachineSessions,
    chosen: MissionAgent?,
    enabled: Boolean,
    detail: String? = null,
    change: (MissionAgent) -> Unit,
) {
    val sheet = remember { AgentSheetState() }
    val agentId = chosen?.agent
    val connection = source.connected
    DisposableEffect(sessions, agentId) {
        val leave = agentId?.let(sessions.models::hold)
        onDispose { leave?.invoke() }
    }
    val choices =
        AgentChoices(
            sessions.models,
            connection.takeIf { sessions.agents.listed(it) != null },
            sessions.agents.cached.find { it.id == agentId },
            agentId,
            ModelChoice(chosen?.model, chosen?.thinkingLevel),
            mode = null,
            busy = !enabled,
            modeBusy = !enabled,
            failure = null,
            chooseModel = { next -> agentId?.let { change(next.asMissionAgent(it)) } },
            chooseMode = {},
            agents = sessions.agents.cached,
            starting = true,
            stars = sessions.stars.on(connection),
            chooseOther = { change(ModelChoice(it.model).asMissionAgent(it.agent)) },
            speed = false,
            ultracode = false,
            preferences = sessions.agentPreferences.current,
        )
    val running = Running(choices)
    val able = enabled && choices.agents.isNotEmpty()
    NavRow(
        title,
        tag,
        detail = detail,
        value = listOfNotNull(running.name ?: "No agent", running.levelName).joinToString(" · "),
        enabled = able,
    ) {
        sheet.show()
    }
    if (sheet.open && able) AgentSheet(choices, running, sheet)
}
