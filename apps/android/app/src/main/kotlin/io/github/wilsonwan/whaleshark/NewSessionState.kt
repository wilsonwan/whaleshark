package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.StartResult
import java.util.UUID
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** The preferred mode, or else the nearest stricter one. Null when the agent offers neither. */
internal fun startingMode(offers: List<OfferedMode>, preferred: String?): PermissionMode? {
    val limit = PermissionMode.entries.find { it.wire == preferred } ?: PermissionMode.FULL_ACCESS
    return offers.lastOrNull { it.mode <= limit }?.mode
}

/** The newest session that a person started. */
private fun DirectorySnapshot.lastUsed() =
    entities.values
        .mapNotNull { it.data as? EntityData.Session }
        .filter { it.parent == null && it.startedBy == null && it.schedule == null }
        .maxByOrNull { it.created }

/** The project [id], made while the lists showed the project [under], if only one. */
internal data class MadeProject(val id: String, val under: String?)

internal data class StartChoices(
    val project: ProjectChoice?,
    val agent: Agent?,
    val mode: PermissionMode?,
    val draft: Draft,
    val choice: ModelChoice,
    val epoch: String?,
    val base: Base?,
    /** The mode that [mode] stands for. */
    val wanted: String? = null,
    val copilotAgent: String? = null,
) {
    val attachmentProblem
        get() =
            draft.attachmentProblem(agent)
                ?: draft.chips
                    .filter { it.ready == null }
                    .takeIf { it.isNotEmpty() }
                    ?.let { unsent ->
                        if (unsent.all { it.state is ChipState.Uploading }) "Waiting for uploads"
                        else "Upload the saved files first."
                    }

    val modeProblem
        get() =
            if (agent == null || agent.offers().isEmpty() || mode != null) null
            else
                "${agent.displayName.oneLine()} does not offer ${wanted.orEmpty().modeName()}. Choose a permission level to start."
}

/** Why a new session on [machine] cannot take a message now, or null. */
internal fun blocked(machine: MachineSessions): String? {
    val key = DraftKey(machine.machineId, null)
    return when {
        machine.clones.incoming?.waiting != null ->
            "A message is waiting for a clone. Wait for it to send or press Edit in New session."
        machine.newSession.pending != null || machine.drafts.protected(key) ->
            "Finish starting the pending session first."
        machine.drafts[key].chips.isNotEmpty() ->
            "Finish or remove the attachments in New session first."
        else -> null
    }
}

internal class NewSessionState(override val machine: MachineSessions) : Dictated {
    private val incoming
        get() = machine.clones.incoming

    fun forClone() {
        made = null
        clearOrigin()
        projectId = null
        untilAFolder = false
        destination = null
        failure = null
        fetchFailed = false
        worktree.propose(null)
    }

    private val key = DraftKey(machine.machineId, null)
    private val directory
        get() = machine.link.directory.snapshot.value

    private val agents
        get() = machine.agents

    override val input: MessageInput =
        MessageInput(
            machine,
            key,
            {
                pending == null && incoming?.waiting == null && !(dictating && conversation != null)
            },
            { agentId },
            { place?.project },
            onEmpty = {
                clearOrigin()
                updateDirectory(directory)
            },
        ) { connection ->
            val project = projectId
            val snapshot = directory
            val epoch = snapshot.cursor?.epoch
            when {
                !opened || project == null || epoch == null -> null
                project == NO_FOLDER ->
                    if (ACP_OFFERS in connection.features && agentId?.startsWith("acp") == true)
                        SuggestionTarget(null, agentId, epoch, chosen.model)
                    else null
                snapshot.project(project)?.archived != false -> null
                else -> SuggestionTarget(FileTarget.Project(project), agentId, epoch, chosen.model)
            }
        }

    val waiting = WaitingFiles(input)
    private var projectId by mutableStateOf<String?>(null)

    /** No folder stands here only because there is none yet. The first one added replaces it. */
    private var untilAFolder = false
    private var agentId by mutableStateOf<String?>(null)
    private var custom by mutableStateOf<Pair<String, String?>?>(null)

    fun chooseCopilot(project: String, id: String?) {
        if (project != projectId || pending != null) return
        stopWaiting()
        custom = project to id
    }

    private var chosen by mutableStateOf(ModelChoice())

    private data class DraftOption(val model: String?, val value: String)

    private val options = mutableStateMapOf<Pair<String?, String?>, Map<String, DraftOption>>()

    fun acpControls(agent: Agent?, connection: Connected?): AcpControls? {
        val key = projectId to agentId
        val target = projectId?.takeUnless { it == NO_FOLDER }?.let { FileTarget.Project(it) }
        val model = chosen.model
        val draft = options[key].orEmpty().mapValues { it.value.value }
        return acpControlsFor(machine, agent, connection, target, draft) { items ->
            if (items.isEmpty()) options.remove(key)
            else
                options[key] =
                    options[key].orEmpty() + items.mapValues { DraftOption(model, it.value) }
        }
    }

    private var savedModel = false
    private val draftModels = mutableMapOf<String, ModelChoice>()

    /** Whether the person chose it for the message that is being written, for any project. */
    private var pickedModel = false
    private var pickedMode by mutableStateOf(false)

    /** The start of its project that the agent and model follow, or null. */
    private var followedOwn: String? = null
    private var disabledAgents = emptySet<String>()

    /** The start of a project that its agent turned out not to offer here. */
    private var missingOwn by mutableStateOf<String?>(null)
    var unavailable by mutableStateOf(false)
        private set

    override var draft: Draft
        get() = machine.drafts[key]
        set(value) {
            if (draft !== value) stopWaiting()
            machine.drafts[key] = value
        }

    override var cleanUpFailure by mutableStateOf<String?>(null)
    override val sending = false
    override val reserved
        get() = pending != null || incoming?.waiting != null

    override val shown
        get() = opened

    override val place
        get() =
            projectId
                ?.takeIf { directory.project(it)?.archived == false }
                ?.let { DictationPlace(it, agentId, worktree.base) }

    override var conversation by mutableStateOf<VoiceConversation?>(null)

    val modelSheet = AgentSheetState()
    private var opened = false
    val modelAgent
        get() = agentId.takeIf { opened || pending != null || incoming?.waiting != null }

    private var followed: KeptModel? = null
    var visit = 0
        private set

    var lastProject: String? = null

    /** The project made or added last, where new sessions start until another is chosen. */
    var made by mutableStateOf<MadeProject?>(null)
        private set

    var pending by mutableStateOf<StartChoices?>(null)
        private set

    var named by mutableStateOf(false)
        private set

    fun nameComputer(value: Boolean) {
        stopWaiting()
        named = value
        machine.drafts.origin(key)?.let {
            machine.drafts.belongsTo(key, it.copy(namedComputer = value))
        }
        retryAt = null
        fetchFailed = false
    }

    fun mayShare(sent: StartChoices) =
        comparison.rows == null &&
            conversation == null &&
            sent.copilotAgent == null &&
            sent.choice.contextTier == null &&
            sent.canShare() &&
            (proposal == null || proposedFrom == null)

    private var selection: Job? = null
    var choosing by mutableStateOf<String?>(null)
        private set

    fun stopWaiting() {
        selection?.cancel()
    }

    private var retryAt: Pair<StartChoices, StartComputer>? = null

    var startingOn by mutableStateOf<MachineSessions?>(null)
        private set

    var destination by mutableStateOf<String?>(null)
        private set

    private var error by mutableStateOf<String?>(null)
    override var failure: String?
        get() = error ?: machine.drafts.warnings[key]
        set(value) {
            if (value == null) machine.drafts.warnings.remove(key)
            error = value
        }

    val worktree = WorktreeChoice(machine)
    val comparison = ComparisonState(this, key)

    fun openComparison(id: String) {
        destination = id
    }

    private class Preparation(val connection: Connected, val project: String, val base: Base) {
        val id = UUID.randomUUID().toString()
        var sent = false
    }

    private var preparing: Preparation? = null

    fun prepare(automatic: Boolean) {
        if (pending != null && preparing?.sent == true) return
        val connection = machine.connection
        val project = projectId
        val base = worktree.base
        if (
            !opened ||
                automatic && !named ||
                pending != null ||
                draft.text.isBlank() ||
                connection == null ||
                WORKTREE_PREPARATION !in connection.features ||
                settings()?.prepareWorktrees != true ||
                project == null ||
                project == NO_FOLDER ||
                !availableProject(project) ||
                base == null ||
                !worktree.ready
        ) {
            releasePreparation()
            return
        }
        val current = preparing
        if (
            current != null &&
                current.connection === connection &&
                current.project == project &&
                current.base == base
        )
            return
        releasePreparation()
        val next = Preparation(connection, project, base)
        preparing = next
        machine.scope.launch { machine.actions.prepare(connection, project, base, next.id) }
    }

    fun releasePreparation() {
        val old = preparing ?: return
        preparing = null
        if (!old.sent)
            machine.scope.launch { machine.actions.releasePreparation(old.connection, old.id) }
    }

    var fetchFailed by mutableStateOf(false)
        private set

    private fun observePlaces(fresh: Boolean = false) {
        val connection = machine.connection
        val project = projectId?.takeIf { it != NO_FOLDER && availableProject(it) }
        if (!opened && pending == null) return
        if (fresh && connection != null && project != null) worktree.load(connection, project)
        else worktree.observe(connection, project)
        val source = proposedFrom?.source?.takeIf { proposal != null }
        worktree.propose(source?.let { Base.Remote(it.remote, it.branch) })
    }

    private var proposal: Pair<String, Project>? by mutableStateOf(null)
    private var proposedFrom: StartedFrom? = null

    /** Without a [project] it is the one that a new session would start in. */
    fun propose(project: String?, text: String, from: StartedFrom? = null): Boolean {
        val snapshot = directory
        val folder = project?.let {
            if (!availableProject(it)) return false
            Project(it, snapshot.project(it) ?: return false)
        }
        val epoch = snapshot.cursor?.epoch ?: return false
        if (blocked(machine) != null) return false
        nameComputer(false)
        val draft = Draft(text)
        machine.drafts[key] = draft
        if (machine.drafts[key] !== draft) return false
        machine.drafts.settle(key)
        if (folder != null && incoming != null) machine.clones.leaveDraft()
        proposal = folder?.let { epoch to it }
        proposedFrom = from
        failure = null
        open(project)
        return true
    }

    /** Goes on with the project and the item of a message from before the app was closed. */
    private fun resume() {
        if (incoming != null || visit == 0 || pending != null || !machine.drafts.restored(key))
            return
        val snapshot = directory
        val epoch = snapshot.cursor?.epoch ?: return
        val origin = machine.drafts.origin(key).takeIf { !machine.drafts[key].empty }
        machine.drafts.settle(key)
        if (origin == null) return
        projectId = origin.project
        named = origin.namedComputer
        if (origin.from != null) {
            val data = snapshot.project(origin.project) ?: return
            proposal = epoch to Project(origin.project, data.copy(archived = false))
            proposedFrom = origin.from
        }
    }

    private fun noteOrigin() {
        val project = projectId ?: return
        if (machine.drafts.restored(key)) return
        machine.drafts.belongsTo(
            key,
            Origin(project, proposedFrom.takeIf { proposal != null }, named),
        )
    }

    private fun matches(snapshot: DirectorySnapshot): Boolean {
        val (epoch, folder) = proposal ?: return true
        return snapshot.cursor?.epoch == epoch && snapshot.project(folder.id) == folder.data
    }

    private fun clearOrigin() {
        proposal = null
        proposedFrom = null
        machine.drafts.forgetOrigin(key)
    }

    fun open(filter: String?, compact: Boolean = false) {
        if (draft.empty) {
            clearOrigin()
            nameComputer(false)
        }
        input.dismiss()
        input.invalidatePicker()
        visit++
        opened = true
        destination = null
        startingOn = null
        if (!compact && filter != null && incoming != null && !reserved) chooseProject(filter)
        val kept = proposal == null && !draft.empty && projectId != null && visit > 1
        if (pending == null && !kept && incoming == null) {
            custom = null
            val list = directory.projectList(filter, forNewSession = true)
            if (made?.under != filter) made = null
            draftModels.clear()
            pickedModel = false
            pickedMode = false
            projectId =
                proposal?.second?.id
                    ?: list.chosen.id
                    ?: lastProject?.takeUnless { directory.project(it)?.archived == true }
                    ?: newestProject()
            updateProjects(list.projects)
            followModel()
        }
        resume()
        takeMadeProject()
        followProject()
        noteOrigin()
        if (compact) {
            if (agents.cached.isNotEmpty()) updateAgents(agents.cached)
            machine.models.observe()
        } else expand(refresh = true)
    }

    fun expand(refresh: Boolean = false) {
        if (refresh) machine.connection?.let(agents::refresh)
        observePlaces(fresh = true)
    }

    private fun settings(snapshot: DirectorySnapshot = directory) =
        snapshot.entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings

    /** Takes the agent and model chosen last, or else those that are set. */
    private fun followModel() {
        val own = chosenProject()?.ownAgent()
        val kept = machine.kept.model.takeIf { pickedModel || it?.own == own }
        followed = machine.kept.model
        followedOwn = own
        disabledAgents = disabledHere()
        val agent =
            kept?.agent
                ?: ownAgent()?.agent
                ?: settings()?.newSessionAgent?.agent
                ?: directory.lastUsed()?.agent
        agentId = agent
        resetModel(agent)
        if (kept != null) {
            chosen = kept.choice
            savedModel = true
        }
    }

    /** Takes the start of the project where that is another one than before. */
    private fun followProject() {
        if (incoming != null || visit == 0 || pending != null) return
        if (disabledHere() != disabledAgents) {
            followAgain()
            return
        }
        if (chosenProject()?.ownAgent() == followedOwn) return
        missingOwn = null
        if (pickedModel) followedOwn = chosenProject()?.ownAgent() else followAgain()
    }

    private fun followAgain() {
        followModel()
        if (agents.cached.isNotEmpty()) updateAgents(agents.cached)
        machine.models.observe()
        val agent = agentId ?: return
        machine.connection
            ?.let { machine.models.offered(it, agent) }
            ?.let { checkModels(agent, it) }
    }

    private fun chosenProject() = projectId?.let { id ->
        directory.project(id)?.let { Project(id, it) }
    }

    /** The start of the project itself, unless this computer cannot offer it. */
    private fun ownAgent() =
        chosenProject()?.takeUnless { it.ownAgent() == missingOwn }?.data?.startAgent

    private fun keepModel(agent: String, choice: ModelChoice) {
        val over = settings()?.agentDefault(agent).orEmpty()
        val own = chosenProject()?.ownAgent()
        val kept = KeptModel(agent, choice.copy(ultracode = false, contextTier = null), over, own)
        draftModels[agent] = kept.choice
        pickedModel = true
        followed = kept
        machine.keep(machine.kept.copy(model = kept))
    }

    private fun followDefaults() {
        val settings = settings() ?: return
        machine.keep(machine.kept.under(settings))
        if (visit != 0 && pending == null && machine.kept.model != followed) {
            followModel()
            if (agents.cached.isNotEmpty()) updateAgents(agents.cached)
        }
    }

    private val offersNoFolder
        get() = machine.connection?.features?.contains(NO_FOLDER) == true

    private val keepNoFolder
        get() = projectId == NO_FOLDER && (machine.connection == null || offersNoFolder)

    private fun availableProject(id: String?) =
        if (id == NO_FOLDER) offersNoFolder
        else id != null && directory.project(id)?.let { !it.withoutFolder && !it.archived } == true

    fun archived(snapshot: DirectorySnapshot) =
        projectId?.let { snapshot.project(it)?.archived } == true

    private fun newestProject() =
        directory
            .sessions()
            .firstOrNull { directory.project(it.session.project)?.archived == false }
            ?.session
            ?.project

    /**
     * Takes the text typed on another connection, which gets the text of this one in exchange. The
     * attachments stay, as they were uploaded to their connection.
     */
    fun exchangeText(other: NewSessionState, name: String) {
        if (reserved || other.reserved || dictating || other.dictating) return
        val (from, to) = if (other.draft.text.isEmpty()) this to other else other to this
        val source = from.machine.drafts
        val destination = to.machine.drafts
        if (!source.canEdit(from.key) || !destination.canEdit(to.key)) return
        val limit = ProtocolLimits.MAX_MESSAGE_LENGTH
        val rest = from.draft.edit(to.draft.text, limit, puttingBack = true)
        val moved = to.draft.edit(from.draft.text, limit, puttingBack = true)
        val freesSlot = source === destination && rest.empty
        if (to.draft.empty && !moved.empty && !freesSlot && !destination.canReserve(to.key)) return
        from.acceptExchange(rest)
        to.acceptExchange(moved)
        waiting.add(other.waiting.release(), other.waiting.problems)
        other.waiting.clear()
        if (other.input.draft.chips.isNotEmpty())
            input.report("The attachments stay on ${name.oneLine()}. Add them here again.")
    }

    private fun acceptExchange(next: Draft) {
        input.invalidatePicker()
        proposal = null
        proposedFrom = null
        worktree.propose(null)
        machine.drafts.settle(key)
        val project = projectId ?: machine.drafts.origin(key)?.project
        if (project != null) machine.drafts.belongsTo(key, Origin(project, namedComputer = named))
        draft = next
    }

    /** Opens in place of the form of another connection, on that [project] of its own. */
    fun takeOver(other: NewSessionState, from: String, project: String?) {
        open(null)
        if (incoming == null && other.incoming == null) exchangeText(other, from)
        if (project != null && directory.project(project) != null) chooseProject(project)
    }

    /** Goes on with what was chosen before, such as after the phone was folded. */
    fun restore(filter: String?) {
        if (opened) return
        if (visit == 0) return open(filter.takeIf { incoming == null })
        opened = true
        machine.connection?.let(agents::refresh)
        observePlaces()
    }

    fun close(starting: Boolean = false) {
        releasePreparation()
        if (!starting) stopWaiting()
        conversation?.left()
        modelSheet.close()
        input.leave()
        opened = false
        machine.models.observe()
    }

    /** Starts [agent] with the model set, used last or saved for it, until the person chooses. */
    private fun resetModel(agent: String?) {
        val preset = ownAgent()?.takeIf { it.agent == agent } ?: settings()?.newSessionAgent
        if (preset != null && preset.agent == agent) {
            chosen = ModelChoice(preset.model, preset.thinkingLevel, preset.fast)
            savedModel = false
            unavailable = false
            return
        }
        val used = directory.lastUsed().takeIf { preset == null && it?.agent == agent }
        if (used != null) {
            chosen = used.choice.copy(ultracode = false, contextTier = null)
            savedModel = true
            unavailable = false
            return
        }
        val saved = agent?.let { machine.agentPreferences.current?.get(it)?.startWith }
        chosen = ModelChoice(saved)
        savedModel = saved != null
        unavailable = false
    }

    fun checkModels(agent: String, models: List<AgentModel>) {
        if (agentId != agent || chosen.offeredBy(models)) return
        if (followsOwn(agent)) {
            missingOwn = followedOwn
            followAgain()
        } else if (savedModel) dropSavedModel() else unavailable = true
    }

    private fun followsOwn(agent: String): Boolean {
        val own = ownAgent() ?: return false
        return own.agent == agent && chosen == ModelChoice(own.model, own.thinkingLevel, own.fast)
    }

    private fun dropSavedModel() {
        chosen = ModelChoice()
        savedModel = false
    }

    fun chooseModel(
        connection: Connected,
        agent: String,
        previous: ModelChoice,
        choice: ModelChoice,
    ) {
        stopWaiting()
        if (
            pending != null ||
                agent != modelAgent ||
                previous != chosen ||
                connection !== machine.connection ||
                machine.agents.agent(connection, agent) == null ||
                !choice.offeredBy(machine.models.offered(connection, agent))
        )
            return
        chosen = choice
        savedModel = false
        unavailable = false
        keepModel(agent, choice)
    }

    private fun updateProjects(projects: List<ProjectChoice>) {
        if (incoming != null || proposal != null || keepNoFolder && !untilAFolder) return
        if (
            offersNoFolder &&
                (projects.none { it.id != null } ||
                    projectId?.let { directory.project(it)?.withoutFolder } == true)
        ) {
            if (projectId != NO_FOLDER) untilAFolder = projects.none { it.id != null }
            projectId = NO_FOLDER
            return
        }
        if (projectId == null || projects.none { it.id == projectId })
            projectId = projects.firstOrNull { it.id != null }?.id
    }

    fun updateDirectory(snapshot: DirectorySnapshot) {
        if (
            visit != 0 &&
                (projectId == null || draft.empty && waiting.files.isEmpty() && !dictating) &&
                snapshot.project(projectId.orEmpty())?.archived != false
        )
            updateProjects(snapshot.projectList(null, forNewSession = true).projects)
        followDefaults()
        resume()
        takeMadeProject()
        followProject()
        noteOrigin()
        observePlaces()
    }

    private fun disabledHere() =
        machine.folderPreferences(chosenProject()?.data).orEmpty().filterValues { it.off }.keys

    private fun readyAgent(list: List<Agent>): Agent? {
        val preferences = machine.folderPreferences(chosenProject()?.data)
        val ready = list.filter { it.state == AgentState.READY && !preferences.off(it.id) }
        return ready.find { it.id == agentId }
            ?: ready.find { it.id == settings()?.newSessionAgent?.agent }
            ?: ready.find { it.id == directory.lastUsed()?.agent }
            ?: ready.firstOrNull()
    }

    fun updateAgents(list: List<Agent>) {
        if (visit != 0 && pending == null && machine.kept.model != followed) followModel()
        val agent = readyAgent(list)
        if (agent?.id != agentId) resetModel(agent?.id)
        if (agent?.models != true && chosen.model != null)
            if (savedModel || agent?.let { followsOwn(it.id) } == true) dropSavedModel()
            else unavailable = true
        agentId = agent?.id
        input.validate()
    }

    /** Lets the form be in a project that was just made, which the directory may not list yet. */
    fun startIn(project: String) {
        if (reserved) return
        if (incoming != null) machine.clones.leaveDraft()
        made = MadeProject(project, machine.project.value)
        takeMadeProject()
        followProject()
    }

    /** Chooses [project] unless a send has reserved the form. */
    fun startHere(project: String) {
        chooseProject(project)
        startIn(project)
    }

    fun leaveMade() {
        made = null
    }

    private fun takeMadeProject() {
        val project = made?.id ?: return
        if (directory.project(project)?.archived == true) {
            made = null
            return
        }
        if (visit == 0 || pending != null || proposal != null || !availableProject(project)) return
        projectId = project
    }

    fun chooseProject(id: String, keepAgent: Boolean = false) {
        stopWaiting()
        if (reserved) return
        made = null
        if (availableProject(id)) {
            if (incoming != null) machine.clones.leaveDraft()
            machine.drafts.settle(key)
            proposal = null
            projectId = id
            untilAFolder = false
            if (keepAgent) followedOwn = chosenProject()?.ownAgent() else followProject()
            noteOrigin()
        }
        observePlaces()
        input.validate()
    }

    /**
     * Chooses a model, or the agent's own default. It may belong to another agent whose models are
     * not read yet.
     */
    fun chooseModelOf(agent: String, model: String?) {
        stopWaiting()
        if (
            pending != null ||
                agent in disabledHere() ||
                agents.cached.none { it.id == agent && it.state == AgentState.READY }
        )
            return
        agentId = agent
        chosen = draftModels[agent]?.takeIf { it.model == model } ?: ModelChoice(model)
        savedModel = false
        unavailable = false
        keepModel(agent, chosen)
        machine.connection?.let { connection ->
            machine.models.offered(connection, agent)?.let { checkModels(agent, it) }
        }
        input.validate()
        machine.models.observe()
    }

    fun chooseMode(agent: Agent, mode: PermissionMode) {
        stopWaiting()
        if (
            pending == null &&
                agent == readyAgent(agents.cached) &&
                agent.offers().any { it.mode == mode }
        ) {
            agentId = agent.id
            val over = settings()?.defaultPermissionMode.orEmpty()
            val own = chosenProject()?.ownMode()
            pickedMode = true
            machine.keep(machine.kept.copy(mode = KeptMode(mode, over, own)))
        }
    }

    fun edit(text: String) {
        stopWaiting()
        input.edit(text)
    }

    private fun wantedMode(snapshot: DirectorySnapshot): String {
        val settings = settings(snapshot)
        val kept = if (settings == null) machine.kept else machine.kept.under(settings)
        val project = projectId?.let { id -> snapshot.project(id)?.let { Project(id, it) } }
        return kept.mode?.takeIf { pickedMode || it.own == project?.ownMode() }?.mode?.wire
            ?: project?.data?.startMode
            ?: settings?.defaultPermissionMode
            ?: PermissionMode.FULL_ACCESS.wire
    }

    /** Null for a mode of the project that this app does not know, so that the person chooses. */
    private fun mode(agent: Agent?, snapshot: DirectorySnapshot): PermissionMode? {
        val wanted = wantedMode(snapshot)
        val own = projectId?.let(snapshot::project)?.startMode
        if (wanted == own && PermissionMode.entries.none { it.wire == own }) return null
        return startingMode(agent?.offers().orEmpty(), wanted)
    }

    fun choices(snapshot: DirectorySnapshot, list: ProjectList): StartChoices {
        pending?.let {
            return it
        }
        val agent = readyAgent(agents.cached)
        val project =
            if (keepNoFolder) ProjectChoice(NO_FOLDER, "No folder", 0)
            else if (archived(snapshot)) null
            else list.projects.find { it.id != null && it.id == projectId && matches(snapshot) }
        return StartChoices(
            project,
            agent,
            mode(agent, snapshot),
            machine.drafts[key],
            chosen,
            snapshot.cursor?.epoch,
            worktree.base.takeUnless { projectId == NO_FOLDER },
            wantedMode(snapshot),
            custom
                ?.takeIf {
                    it.first == project?.id &&
                        agent?.id == "copilot" &&
                        machine.connection?.features?.contains(COPILOT_OPTIONS) == true
                }
                ?.second,
        )
    }

    private suspend fun chooseComputer(
        pool: AutomaticStart,
        agent: String,
        eligible: () -> Boolean,
    ): SessionResult<StartComputer> = coroutineScope {
        selection = coroutineContext.job
        choosing = "Choosing a computer…"
        val watchers =
            pool.candidates.map { candidate ->
                launch {
                    candidate.machine.link.state.first { it !== candidate.connection }
                    failure = STALE_COMPUTER
                    stopWaiting()
                }
            }
        try {
            pool.choose(agent, eligible) { place ->
                choosing = "All computers are busy. Your place in line is $place."
            }
        } finally {
            watchers.forEach { it.cancel() }
        }
    }

    /** False when it did not start. */
    fun start(
        connection: Connected,
        sent: StartChoices,
        automatic: AutomaticStart? = null,
        withoutFetch: Boolean = false,
        checkout: Boolean = false,
    ): Boolean {
        if (incoming != null) return false
        val project = sent.project?.id ?: return false
        val agent = sent.agent ?: return false
        fun eligible(): Boolean {
            val snapshot = directory
            val read = agents.current(connection) as? SessionResult.Success ?: return false
            return machine.connection === connection &&
                sent.draft === machine.drafts[key] &&
                sent.draft.chips.all { it.ready != null } &&
                sent.draft.attachmentProblem(agents.agent(connection, agent.id)) == null &&
                projectId == project &&
                matches(snapshot) &&
                availableProject(project) &&
                agentId == agent.id &&
                agent.id !in disabledHere() &&
                agent.state == AgentState.READY &&
                agent in read.value &&
                sent.modeProblem == null &&
                sent.mode == mode(agent, snapshot) &&
                sent.epoch == snapshot.cursor?.epoch &&
                (if (project == NO_FOLDER || checkout) sent.base == null
                else sent.base == worktree.base && worktree.ready) &&
                sent.choice == chosen &&
                !unavailable &&
                sent.choice.offeredBy(machine.models.offered(connection, agent.id))
        }
        if (
            pending != null ||
                dictating ||
                input.secretProblem() != null ||
                sent.draft !== machine.drafts[key] ||
                !sent.draft.sendable ||
                !eligible()
        )
            return false
        val retry =
            retryAt
                ?.takeIf { (previous, _) ->
                    val remote = previous.base as? Base.Remote
                    withoutFetch &&
                        remote != null &&
                        remote.copy(fetch = false) == sent.base &&
                        previous.project?.id == project &&
                        previous.epoch == sent.epoch &&
                        previous.draft === sent.draft &&
                        previous.agent?.id == agent.id &&
                        previous.mode == sent.mode &&
                        previous.copilotAgent == sent.copilotAgent &&
                        previous.choice == sent.choice
                }
                ?.second
        val pool = automatic?.takeIf { retry == null && !named && mayShare(sent) }
        if (pool != null && !pool.matches(machine, project)) {
            failure = STALE_COMPUTER
            return false
        }
        retryAt = null
        startingOn = null
        fetchFailed = false
        if (comparison.rows != null) return comparison.start(connection, sent)
        input.invalidatePicker()
        val origin = visit
        input.focus(false)
        val preparation = preparing?.takeIf {
            pool == null &&
                retry == null &&
                !it.sent &&
                it.connection === connection &&
                it.project == project &&
                it.base == sent.base &&
                settings()?.prepareWorktrees == true
        }
        preparation?.sent = true
        pending = sent
        machine.dictation.closeFirstTalk(this)
        failure = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val source = machine.drafts.Start(key)
            var remote: Drafts.Start? = null
            val message = UUID.randomUUID().toString()
            try {
                val target =
                    if (pool == null) retry
                    else {
                        val result = chooseComputer(pool, agent.id, ::eligible)
                        ensureActive()
                        when (result) {
                            is SessionResult.Failure -> {
                                failure = result.message
                                return@launch
                            }
                            is SessionResult.Success -> result.value
                        }
                    }
                selection = null
                choosing = null
                if (target != null && (!target.current() || !eligible())) {
                    failure = STALE_COMPUTER
                    return@launch
                }
                val there = target?.machine ?: machine
                val on = target?.connection ?: connection
                val local = target?.project ?: project
                startingOn = there
                if (there !== machine) remote = there.drafts.Start(DraftKey(there.machineId, null))
                val draft = options[project to agent.id].orEmpty()
                val model = sent.choice.model
                val kept =
                    if (draft.values.all { it.model == model }) draft
                    else {
                        if (ACP_OFFERS !in on.features) {
                            failure = STALE_COMPUTER
                            return@launch
                        }
                        val folder =
                            local.takeUnless { it == NO_FOLDER }?.let { FileTarget.Project(it) }
                        val call = acpOffers(agent.id, folder, model)
                        val reply = there.actions.setup(on, call) { eligible() } ?: return@launch
                        if (reply is SessionResult.Failure) {
                            failure = reply.message
                            return@launch
                        }
                        val offered = (reply as SessionResult.Success).value.options
                        draft.filter { (id, item) ->
                            item.model == model ||
                                offered.any { row ->
                                    row.id == id && row.choices.any { it.value == item.value }
                                }
                        }
                    }
                val start = remote ?: source
                val windowModel =
                    if (
                        agent.id == "copilot" &&
                            COPILOT_OPTIONS in on.features &&
                            (sent.choice.model != null || sent.copilotAgent == null)
                    )
                        sent.choice.running(there.models.offered(on, agent.id).orEmpty())
                    else null
                val tier =
                    sent.choice.contextTier
                        ?: windowModel?.takeIf { it.windows().isNotEmpty() }?.preferredTier()?.id
                val result =
                    there.actions.start(
                        project = local,
                        agent = agent.id,
                        text = sent.draft.message,
                        attachments = sent.draft.attachments,
                        mode = sent.mode,
                        connection = on,
                        acpOptions = kept.mapValues { it.value.value },
                        model = sent.choice.model ?: windowModel?.id?.takeIf { tier != null },
                        thinkingLevel = sent.choice.level,
                        fast = sent.choice.fast,
                        worktree = sent.base,
                        copilotAgent = sent.copilotAgent,
                        contextTier = tier,
                        preparation = preparation?.id,
                        ultracode = sent.choice.ultracode && agent.id == ULTRACODE_AGENT,
                        from = proposedFrom.takeIf { proposal != null },
                        key = message,
                        secrets = input.temporary,
                        onCreated = start::created,
                        projectCurrent = {
                            if (target != null) it == local && target.current()
                            else
                                project == NO_FOLDER ||
                                    it == project && availableProject(project) && matches(directory)
                        },
                        eligible = { eligible() && target?.current() != false },
                    )
                when (result) {
                    is StartResult.Refused -> {
                        failure = result.failure.displayMessage()
                        fetchFailed = result.failure.code == ErrorCodes.FETCH_FAILED
                        if (fetchFailed && target != null) retryAt = sent to target
                        there.connection?.let(there.agents::refresh)
                    }
                    is StartResult.Uncertain ->
                        failure =
                            if (there === machine)
                                "The session may have been created. Check the session list before starting again."
                            else
                                "The session may have been created on ${there.name.oneLine()}. Check its session list before starting again."
                    is StartResult.Started -> {
                        made = null
                        draftModels.clear()
                        options.clear()
                        pickedModel = false
                        pickedMode = false
                        named = false
                        there.used(on, agent.id, sent.choice)
                        finish(result, there, on, sent.draft, origin, message)
                    }
                }
            } finally {
                selection = null
                choosing = null
                remote?.close()
                source.close()
                pending = null
                machine.models.observe()
            }
        }
        return true
    }

    private suspend fun finish(
        result: StartResult.Started,
        there: MachineSessions,
        connection: Connected,
        draft: Draft,
        origin: Int,
        key: String,
    ) {
        val session = EntityKey("session", result.id)
        val link = there.link
        combine(link.directory.snapshot, link.state, ::Pair).first { (snapshot, state) ->
            session in snapshot.entities || state is Connected && state !== connection
        }
        val snapshot = link.directory.snapshot.value
        if (session !in snapshot.entities) {
            failure = "The new session is missing from the session list."
            return
        }
        if (origin == visit) destination = result.id
        val error = result.sendFailure
        if (error?.replyLost == true && input.temporary.isEmpty()) {
            val row = snapshot.entities.getValue(session).data as EntityData.Session
            machine.drafts[this.key] = Draft()
            there.unsent.add(
                result.id,
                draft.saved(),
                delivery = null,
                row,
                key,
                UnsentState.TRIED,
                sentWithKey = MESSAGE_KEYS in connection.features,
            )
        } else if (error != null) {
            val composer = there.composerFor(result.id, checkNotNull(snapshot.cursor).epoch)
            val message =
                if (draft.attachments.isNotEmpty()) error.sendFailure(draft) else error.message
            error.markLost(draft)
            if (!composer.draft.empty || composer.reserved || composer.busy(Operation.SEND)) {
                failure =
                    "$message The session already has a draft. Your first message is still in Start a session."
                composer.failure = failure
                return
            }
            machine.drafts[this.key] = Draft()
            composer.draft = draft
            composer.input.takeSecrets(input.temporary, draft, key)
            composer.failure = message
        } else machine.drafts[this.key] = Draft()
        input.clearSecrets()
        proposal = null
        noteOrigin()
    }
}
