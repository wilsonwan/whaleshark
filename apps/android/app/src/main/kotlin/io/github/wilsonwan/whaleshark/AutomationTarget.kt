package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.NewSessionAgent
import io.github.wilsonwan.whaleshark.protocol.ScheduleDelivery
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.ScheduleWorktree
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** The place in the form, which the draft holds, among what [offers] read. */
private class FormPlace(
    private val offers: WorktreeChoice,
    private val target: TargetDraft,
    private val fetch: () -> Boolean,
    private val change: (TargetDraft) -> Unit,
) : PlaceChoice {
    override val machine
        get() = offers.machine

    override val bases
        get() = offers.bases

    override val failure
        get() = offers.failure

    override val known
        get() = offers.known

    override val worktree
        get() = target.worktree ?: bases?.worktreeByDefault ?: false

    override val base
        get() = if (worktree) target.base ?: bases?.default?.let(::initialBase) else null

    override fun choose(worktree: Boolean) = change(target.copy(worktree = worktree))

    private fun initialBase(base: Base) =
        if (base is Base.Remote) base.copy(fetch = fetch()) else base

    override fun choose(base: Base) = change(target.copy(worktree = true, base = initialBase(base)))

    override fun retry() = offers.retry()
}

/** Where an automation runs, with what the computer offers now for all that was not chosen. */
internal class AutomationTarget(
    val draft: TargetDraft,
    val project: ProjectChoice?,
    val projects: List<ProjectChoice>,
    val session: SessionRow?,
    val sessions: List<SessionRow>,
    val blockedSession: String?,
    val agent: Agent?,
    val choices: AgentChoices,
    val place: PlaceChoice,
    /** Whether the computer lets the person choose how each run reaches the one session. */
    val delivers: Boolean,
    /** The name of the agent of [session] when it takes no messages while it works. */
    val deaf: String?,
    private val before: ScheduleDelivery?,
    private val wasUntouched: Boolean,
    private val byAgent: Boolean,
) {
    /** Why the folder that it works in cannot be saved now, or null. */
    val placeProblem: String?
        get() {
            val base = place.base
            return when {
                wasUntouched || draft.continues -> null
                draft.worktree == null && !place.known -> "Checking where the session can work."
                place.worktree && (base == null || place.bases?.offers(base) != true) ->
                    "Choose the branch that the worktree starts from."
                else -> null
            }
        }

    /** Why the target cannot be saved now, or null. */
    val problem: String?
        get() {
            val choice = choices.choice
            return when {
                wasUntouched -> null
                draft.continues && blockedSession != null -> "Choose an available session."
                draft.continues -> "Choose a session.".takeIf { session == null }
                project == null -> "Choose a folder."
                choices.connection == null -> "Loading agents."
                agent == null || agent.state != AgentState.READY -> "Choose an agent that can run."
                !choice.offeredBy((choices.read as? SessionResult.Success)?.value) ->
                    if (choices.read == null) "Waiting for the model list."
                    else "Choose a model and thinking level that the agent offers."
                !byAgent && draft.mode != null && agent.offers().none { it.mode == draft.mode } ->
                    "Choose permissions that the agent offers."
                else -> placeProblem
            }
        }

    private val delivery
        get() =
            when {
                draft.fresh -> ScheduleDelivery.FRESH
                draft.joins -> ScheduleDelivery.STEER
                before != null -> ScheduleDelivery.QUEUE
                else -> null
            }

    /** What to save, or null to leave the target as it was. */
    fun target(): ScheduleTarget? {
        if (wasUntouched) return null
        if (draft.continues)
            return ScheduleTarget.Same(checkNotNull(session).id, delivery.takeIf { delivers })
        val choice = choices.choice
        return ScheduleTarget.New(
            checkNotNull(project?.id),
            checkNotNull(agent).id,
            choice.model,
            choice.level,
            place.base?.let { ScheduleWorktree(it, draft.hint.trim().ifEmpty { null }) },
            draft.mode.takeUnless { byAgent },
            choice.fast,
            choice.ultracode,
        )
    }
}

private fun NewSessionAgent.choice() = ModelChoice(model, thinkingLevel, fast)

/** The agent that nobody chose, as a new session in [project] would start. */
internal fun MachineSessions.startingAgent(
    settings: EntityData.Settings?,
    project: EntityData.Project?,
): Pair<Agent, ModelChoice>? {
    val preferences = folderPreferences(project)
    val ready = agents.cached.filter { it.state == AgentState.READY && !preferences.off(it.id) }
    val connection = connection
    for (preset in listOfNotNull(project?.startAgent, settings?.newSessionAgent)) {
        val chosen = ready.find { it.id == preset.agent } ?: continue
        val models = connection?.let { this.models.offered(it, chosen.id) }
        val isMissing = models != null && !preset.choice().offeredBy(models)
        if (preset !== project?.startAgent || !isMissing) return chosen to preset.choice()
    }
    return ready.firstOrNull()?.let { it to ModelChoice(preferences?.get(it.id)?.startWith) }
}

/** Reads what the form needs of the computer while it is shown. */
@Composable
internal fun rememberAutomationTarget(
    source: HomeSource,
    sessions: MachineSessions,
    values: AutomationValues,
    enabled: Boolean,
    webhook: Boolean = false,
    change: (TargetDraft) -> Unit,
): AutomationTarget {
    val draft = values.target
    val directory = source.directory
    val connection = source.connected
    val creator = values.original?.madeBy
    val owner = creator?.let { directory.session(it)?.data as? EntityData.Session }
    val projects =
        directory.orderedChoices(connection).filter {
            it.id != null && (creator == null || it.id == owner?.project)
        }
    val wanted = draft.project ?: sessions.newSession.lastProject
    val project =
        projects.find { it.id == wanted } ?: projects.firstOrNull().takeIf { draft.project == null }
    fun blocked(row: SessionRow) = sessions.blocksMessages(row.session.project, row.session.agent)
    val rows =
        remember(directory) { directory.sessions() }
            .filter {
                it.session.parent == null &&
                    (creator == null || it.id == creator) &&
                    (it.id == draft.session || (it.session.archivedAt == null && !blocked(it)))
            }
    val settings =
        directory.entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings
    val start =
        if (draft.agent == null)
            sessions.startingAgent(settings, project?.id?.let(directory::project))
        else null
    val preferences = sessions.folderPreferences(project?.id?.let(directory::project))
    val eligible = offeredAgents(sessions.agents.cached, preferences, null)
    val agent = start?.first ?: eligible.find { it.id == draft.agent }
    val agentId = agent?.id ?: draft.agent?.takeUnless { preferences.off(it) }
    val read = sessions.agents.current(connection)
    val offers = remember(sessions) { WorktreeChoice(sessions) }
    LaunchedEffect(connection) { connection?.let(sessions.agents::refresh) }
    LaunchedEffect(
        connection,
        project?.id,
        draft.continues,
        project?.id?.let(directory::project)?.repositoryDefaults?.worktreeByDefault,
    ) {
        if (!draft.continues) offers.observe(connection, project?.id)
    }
    DisposableEffect(sessions, agentId, draft.continues) {
        val leave = agentId.takeUnless { draft.continues }?.let(sessions.models::hold)
        onDispose { leave?.invoke() }
    }
    val selected = start?.second ?: draft.choice
    val choice = if (webhook) ModelChoice(selected.model, selected.level) else selected
    fun choose(id: String, next: ModelChoice) =
        change(
            draft.copy(
                agent = id,
                choice = next,
                mode = draft.mode.takeIf { id == draft.agent || draft.agent == null },
            )
        )
    val session = rows.find { it.id == draft.session }
    val listener = session?.let { row ->
        sessions.agents.cached.find { it.id == row.session.agent }
    }
    return AutomationTarget(
        draft,
        project,
        projects,
        session,
        rows,
        session?.takeIf(::blocked)?.id,
        agent,
        AgentChoices(
            sessions.models,
            connection.takeIf { sessions.agents.listed(it) != null },
            agent,
            agentId,
            choice,
            mode = null,
            busy = !enabled,
            modeBusy = !enabled,
            failure = null,
            chooseModel = { next -> agentId?.let { choose(it, next) } },
            chooseMode = {},
            agents = eligible,
            starting = true,
            stars = sessions.stars.on(connection),
            chooseOther = { choose(it.agent, ModelChoice(it.model)) },
            speed = !webhook,
            ultracode = !webhook && choice.ultracode,
            preferences = preferences,
        ),
        FormPlace(offers, draft, sessions.fetchFirst, change),
        delivers = !webhook && sessions.automations.delivers,
        deaf = listener?.takeUnless { it.steer }?.name?.oneLine(),
        before = (values.original?.target as? ScheduleTarget.Same)?.delivery,
        wasUntouched = values.original != null && values.draft.target == null,
        byAgent = creator != null,
    )
}
