package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val CREATING = "Creating…"

/** Makes a project on one of the [sources]. The form is [closed] while its page goes. */
@Composable
internal fun NewMission(
    sources: List<HomeSource>,
    draft: MissionDraft,
    back: (() -> Unit)?,
    closed: Boolean = false,
    send: (connection: String, plan: MissionPlan) -> Unit,
) {
    val able = sources.filter { it.takesMissions }
    val source = sources.find { it.id == draft.computer }
    val sessions = source?.takeIf { it.takesMissions || it.connected == null }?.sessions
    fun move(id: String) {
        draft.computer = id
        draft.folders = emptyList()
        draft.choseFolders = false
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
        if (book.starting || closed) CREATING else "Create project",
        source,
        sessions,
        draft,
        goBack,
        busy = book.starting || closed,
        failure = book.startProblem,
        computers = able.takeIf { list -> list.any { it.id != source.id } }.orEmpty(),
        move = ::move,
    ) { plan ->
        send(source.id, plan)
    }
}

@Composable
private fun missionBack(draft: MissionDraft, back: (() -> Unit)?, busy: Boolean): (() -> Unit)? {
    if (back == null) return null
    var discarding by remember { mutableStateOf(false) }
    fun leave() {
        draft.files.sends = false
        if (draft.changed) discarding = true else back()
    }
    BackHandler(draft.changed && !busy, ::leave)
    if (discarding)
        Confirm(
            "Discard this new project?",
            "Discard",
            { discarding = false },
        ) {
            discarding = false
            draft.files.stop()
            back()
        }
    return ::leave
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
    val names = sessions.missions.names
    val projects = directory.orderedChoices(connection).filter { it.id != null }
    val only = projects.singleOrNull()?.id?.takeIf { !names && !draft.choseFolders }
    val folders = draft.folders.ifEmpty { listOfNotNull(only) }
    val settings =
        directory.entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings
    val folder = folders.firstOrNull()?.let(directory::project)
    val start =
        sessions.startingAgent(settings, folder)?.let { (agent, choice) ->
            choice.asMissionAgent(agent.id)
        }
    LaunchedEffect(connection) { connection?.let(sessions.agents::refresh) }
    var problem by remember(draft) { mutableStateOf<MissionProblem?>(null) }
    val enabled = !busy && !draft.files.sends
    val tooOld = draft.files.picks.isNotEmpty() && !sessions.missions.keepsFiles
    fun submit() {
        if (tooOld) {
            problem = MissionProblem(MissionField.FILES, TAKES_NO_FILES)
            return
        }
        val none = MissionAgent("")
        val whole = draft.plan(start ?: none, start ?: none, folders)
        val plan = if (sessions.missions.looks) whole else whole.copy(color = null)
        val preferred = folder?.startMode ?: settings?.defaultPermissionMode
        val preferences = sessions.folderPreferences(folder)
        val found =
            missionProblem(plan, draft.before, preferred, names) { id ->
                sessions.agents.cached.find { it.id == id && !preferences.off(id) }
            }
        problem = found
        if (found?.field?.folded == true) draft.showsMore = true
        if (found != null) return
        if (draft.files.looking) draft.files.sends = true else send(plan)
    }
    LaunchedEffect(draft.files.sends, draft.files.looking) {
        if (!draft.files.sends || draft.files.looking) return@LaunchedEffect
        draft.files.sends = false
        if (connection != null && !busy) submit()
    }
    fun wrong(field: MissionField) = problem?.field == field
    val looks = draft.looks.run { if (sessions.missions.looks) this else copy(color = null) }
    val focus = rememberMissionFocus(draft, draft.choosesLook || draft.step != null)
    if (draft.choosesLook)
        MissionLook(looks, sessions.missions.looks, null, enabled, draft::choose) {
            draft.writes = MissionField.TITLE
            draft.choosesLook = false
        }
    Page(
        title,
        back,
        bottom = {
            Column(missionSide.fillMaxWidth().padding(vertical = 8.dp)) {
                val message =
                    problem?.takeUnless { it.field == MissionField.FILES && !tooOld }?.message
                        ?: failure
                if (connection == null) ConnectionStatus(source.state)
                else if (message != null)
                    Box(Modifier.testTag("project-form-problem")) { MessageLine(message) }
                Action(
                    if (draft.files.sends) CREATING else action,
                    "project-send",
                    Modifier.fillMaxWidth(),
                    enabled = connection != null && enabled && draft.title.isNotBlank(),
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
            NameField(draft, looks, focus, wrong(MissionField.TITLE), enabled)
            FieldName("Goal", names)
            GoalField(draft, focus, names, wrong(MissionField.GOAL), enabled)
            FieldName("Context", names)
            if (!names)
                Caption(
                    "The server on this computer needs a goal and a folder.",
                    missionSide.testTag("project-needs-both"),
                )
            MissionContext(
                source,
                sessions,
                draft,
                projects,
                folders,
                enabled,
                problem.takeIf { wrong(MissionField.FILES) },
            )
            if (computers.isNotEmpty()) ComputerRow(source, computers, enabled, move)
            NavRow(
                "Models, limits and rules",
                "project-more",
                trailing = {
                    RowEnd(if (draft.showsMore) LineIcons.chevronDown else LineIcons.chevronRight)
                },
            ) {
                draft.showsMore = !draft.showsMore
            }
            if (draft.showsMore) MissionMore(source, sessions, draft, start, enabled, names, folder)
        }
    }
}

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
internal fun Picks(title: String, close: () -> Unit, options: @Composable () -> Unit) =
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

/** What has good defaults. Who coordinates and the permissions are chosen only once. */
@Composable
private fun MissionMore(
    source: HomeSource,
    sessions: MachineSessions,
    draft: MissionDraft,
    start: MissionAgent?,
    enabled: Boolean,
    goalIsOptional: Boolean,
    folder: EntityData.Project?,
) {
    val agent = sessions.agents.cached.find { it.id == (draft.coordinator ?: start)?.agent }
    AgentRow(
        "Model of the coordinator",
        "project-coordinator",
        source,
        sessions,
        draft.coordinator ?: start,
        enabled,
        folder = folder,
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
        folder = folder,
    ) {
        draft.worker = it.takeUnless { it == start }
    }
    Stepper("Sessions at once", draft.maxSessions, 1..MissionLimits.SESSIONS, enabled) {
        draft.maxSessions = it
    }
    val aimless = goalIsOptional && draft.goal.isBlank()
    SwitchRow(
        "Has no end",
        "project-endless",
        draft.endless || aimless,
        if (aimless) "Without a goal it goes on until you archive it"
        else "It goes on until you archive it",
        enabled && !aimless,
    ) {
        draft.endless = it
    }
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
internal fun Stepper(
    title: String,
    value: Int,
    range: IntRange,
    enabled: Boolean,
    tag: String = "project-sessions",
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
            "$tag-fewer",
            enabled = enabled && value > range.first,
        ) {
            change(value - 1)
        }
        Text(
            "$value",
            Modifier.widthIn(min = 24.dp).testTag(tag).semantics {
                stateDescription = title
                liveRegion = LiveRegionMode.Polite
            },
            style = MaterialTheme.typography.bodyLarge,
        )
        IconAction(
            LineIcons.chevronRight,
            "More",
            "$tag-more",
            enabled = enabled && value < range.last,
        ) {
            change(value + 1)
        }
    }

/** A null model is the default, which has no level of its own. */
internal fun ModelChoice.asMissionAgent(agent: String) =
    MissionAgent(agent, model, level.takeIf { model != null })

internal fun missionChoices(
    source: HomeSource,
    sessions: MachineSessions,
    chosen: MissionAgent?,
    enabled: Boolean,
    folder: EntityData.Project? = null,
    change: (MissionAgent) -> Unit = {},
): AgentChoices {
    val preferences = sessions.folderPreferences(folder)
    val eligible = offeredAgents(sessions.agents.cached, preferences, null)
    val agentId = chosen?.agent
    val connection = source.connected
    return AgentChoices(
        sessions.models,
        connection.takeIf { sessions.agents.listed(it) != null },
        eligible.find { it.id == agentId },
        agentId,
        ModelChoice(chosen?.model, chosen?.thinkingLevel),
        mode = null,
        busy = !enabled,
        modeBusy = !enabled,
        failure = null,
        chooseModel = { next -> agentId?.let { change(next.asMissionAgent(it)) } },
        chooseMode = {},
        agents = eligible,
        starting = true,
        stars = sessions.stars.on(connection),
        chooseOther = { change(ModelChoice(it.model).asMissionAgent(it.agent)) },
        speed = false,
        ultracode = false,
        preferences = preferences,
        blockedAgent = agentId != null && preferences.off(agentId),
    )
}

internal val Running.words
    get() = listOfNotNull(name ?: "No agent", levelName).joinToString(" · ")

internal fun AgentChoices.agentLabel(running: Running) =
    (agent?.displayName ?: agentId?.oneLine())?.takeUnless { it == running.name }

@Composable
internal fun AgentRow(
    title: String,
    tag: String,
    source: HomeSource,
    sessions: MachineSessions,
    chosen: MissionAgent?,
    enabled: Boolean,
    detail: String? = null,
    usesDefault: Boolean = false,
    folder: EntityData.Project? = null,
    change: (MissionAgent) -> Unit,
) {
    val sheet = remember { AgentSheetState() }
    val agentId = chosen?.agent
    HoldModels(sessions, agentId)
    val choices = missionChoices(source, sessions, chosen, enabled, folder, change)
    val running = Running(choices)
    val able = enabled && choices.agents.isNotEmpty()
    val about = if (usesDefault) choices.agentLabel(running) else detail
    NavRow(title, tag, detail = about, value = running.words, enabled = able) { sheet.show() }
    if (sheet.open && able)
        AgentSheet(
            choices,
            running,
            sheet,
            options = if (usesDefault) defaultModel(choices, running, sheet) else null,
        )
}

@Composable
internal fun HoldModels(sessions: MachineSessions, agent: String?) =
    DisposableEffect(sessions, agent) {
        val leave = agent?.let(sessions.models::hold)
        onDispose { leave?.invoke() }
    }

/** The way back to the model that the agent would choose, where another one is chosen. */
internal fun defaultModel(
    choices: AgentChoices,
    running: Running,
    sheet: AgentSheetState,
): (@Composable () -> Unit)? {
    if (running.wanted == null || running.model?.default == true && choices.choice.level == null)
        return null
    return {
        SheetGroup {
            SheetRow(
                "Use the default",
                "model-default",
                opens(!choices.busy) {
                    choices.chooseModel(choices.choice.switchTo(null))
                    sheet.close()
                },
            )
        }
    }
}
