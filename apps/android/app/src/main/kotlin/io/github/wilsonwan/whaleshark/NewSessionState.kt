package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.StartResult
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal fun startingMode(offers: List<OfferedMode>, preferred: String?): PermissionMode? {
    val limit = PermissionMode.entries.find { it.wire == preferred } ?: PermissionMode.FULL_ACCESS
    return offers.lastOrNull { it.mode <= limit }?.mode ?: offers.firstOrNull()?.mode
}

internal data class StartChoices(
    val project: ProjectChoice?,
    val agent: Agent?,
    val mode: PermissionMode?,
    val draft: Draft,
)

internal class NewSessionState(private val machine: MachineSessions) {
    private val key = DraftKey(machine.machineId, null)
    private val directory
        get() = machine.link.directory.snapshot.value

    private val agents
        get() = machine.agents

    private var projectId by mutableStateOf<String?>(null)
    private var agentId by mutableStateOf<String?>(null)
    private var chosenMode by mutableStateOf<PermissionMode?>(null)
    private var lastAgent: String? = null
    private var visit = 0
    var lastProject: String? = null
    var pending by mutableStateOf<StartChoices?>(null)
        private set

    var destination by mutableStateOf<String?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    fun open(filter: String?) {
        visit++
        destination = null
        if (pending == null) {
            val list = directory.sessionList(filter)
            projectId = list.chosen.id ?: lastProject
            updateProjects(list.projects)
            agentId = lastAgent
            chosenMode = null
            updateAgents(agents.cached)
        }
        machine.connection?.let(agents::refresh)
    }

    private fun updateProjects(projects: List<ProjectChoice>) {
        if (projectId == null || projects.none { it.id == projectId })
            projectId = projects.firstOrNull { it.id != null }?.id
    }

    fun updateDirectory(snapshot: DirectorySnapshot) {
        if (visit != 0 && EntityKey("project", projectId.orEmpty()) !in snapshot.entities)
            updateProjects(snapshot.sessionList(null).projects)
    }

    fun updateAgents(list: List<Agent>) {
        val ready = list.filter { it.state == AgentState.READY }
        val agent = ready.find { it.id == agentId } ?: ready.firstOrNull()
        if (agent?.id != agentId || agent?.offers().orEmpty().none { it.mode == chosenMode })
            chosenMode = null
        agentId = agent?.id
    }

    fun chooseProject(id: String) {
        if (pending == null && EntityKey("project", id) in directory.entities) projectId = id
    }

    fun chooseAgent(id: String) {
        if (pending != null || agents.cached.none { it.id == id && it.state == AgentState.READY })
            return
        if (agentId != id) chosenMode = null
        agentId = id
        lastAgent = id
    }

    fun chooseMode(agent: Agent, mode: PermissionMode) {
        if (
            pending == null &&
                agent.id == agentId &&
                agent in agents.cached &&
                agent.offers().any { it.mode == mode }
        )
            chosenMode = mode
    }

    fun edit(text: String) {
        if (pending == null)
            machine.drafts[key] = machine.drafts[key].edit(text, ProtocolLimits.MAX_MESSAGE_LENGTH)
    }

    private fun mode(agent: Agent?, snapshot: DirectorySnapshot): PermissionMode? {
        val offers = agent?.offers().orEmpty()
        val settings =
            snapshot.entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings
        return chosenMode?.takeIf { mode -> offers.any { it.mode == mode } }
            ?: startingMode(offers, settings?.defaultPermissionMode)
    }

    fun choices(snapshot: DirectorySnapshot, list: SessionList): StartChoices {
        pending?.let {
            return it
        }
        val agent = agents.cached.find { it.id == agentId && it.state == AgentState.READY }
        val project = list.projects.find { it.id != null && it.id == projectId }
        return StartChoices(project, agent, mode(agent, snapshot), machine.drafts[key])
    }

    fun start(connection: Connected, sent: StartChoices) {
        val project = sent.project?.id ?: return
        val agent = sent.agent ?: return
        fun eligible(): Boolean {
            val snapshot = directory
            val read = agents.current(connection) as? SessionResult.Success ?: return false
            return machine.connection === connection &&
                projectId == project &&
                EntityKey("project", project) in snapshot.entities &&
                agentId == agent.id &&
                agent.state == AgentState.READY &&
                agent in read.value &&
                sent.mode == mode(agent, snapshot)
        }
        if (
            pending != null ||
                sent.draft !== machine.drafts[key] ||
                !sent.draft.sendable ||
                !eligible()
        )
            return
        val origin = visit
        lastAgent = agent.id
        pending = sent
        failure = null
        machine.scope.launch {
            try {
                val result =
                    machine.actions.start(
                        project,
                        agent.id,
                        sent.draft.text,
                        sent.mode,
                        connection,
                        ::eligible,
                    )
                when (result) {
                    is StartResult.Refused -> {
                        failure = result.failure.message
                        machine.connection?.let(agents::refresh)
                    }
                    is StartResult.Uncertain ->
                        failure =
                            "The session may have been created. Check the session list before starting again."
                    is StartResult.Started -> finish(result, connection, sent.draft, origin)
                }
            } finally {
                pending = null
            }
        }
    }

    private suspend fun finish(
        result: StartResult.Started,
        connection: Connected,
        draft: Draft,
        origin: Int,
    ) {
        val session = EntityKey("session", result.id)
        val link = machine.link
        combine(link.directory.snapshot, link.state, ::Pair).first { (snapshot, state) ->
            session in snapshot.entities || state is Connected && state !== connection
        }
        val snapshot = directory
        if (session !in snapshot.entities) {
            machine.drafts[key] = draft
            failure = "The new session is missing from the session list."
            return
        }
        if (origin == visit) destination = result.id
        val error = result.sendFailure
        if (error != null) {
            val composer = machine.composerFor(result.id, checkNotNull(snapshot.cursor).epoch)
            val message =
                if (error.replyLost)
                    "The message may have arrived. Check the conversation before sending again."
                else error.message
            if (composer.draft.text.isNotEmpty() || composer.draft.attempted != null) {
                machine.drafts[key] = draft
                failure =
                    "$message The session already has a draft. Your first message is still in New session."
                composer.failure = failure
                return
            }
            composer.draft = draft
            composer.failure = message
        }
        machine.drafts[key] = Draft()
    }
}
