package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.launch

internal data class ModelChoice(
    val model: String? = null,
    val level: String? = null,
    val fast: Boolean = false,
    val ultracode: Boolean = false,
    val contextTier: String? = null,
) {
    fun offeredBy(models: List<AgentModel>?): Boolean {
        if (model == null) return level == null && !fast && contextTier == null
        val selected = models?.find { it.id == model } ?: return false
        if (contextTier != null && selected.contextTiers.orEmpty().none { it.id == contextTier })
            return false
        if (fast && !selected.fast) return false
        return level == null || selected.thinkingLevels.any { it.id == level }
    }

    /** The chosen model, or the one that runs when none is chosen. */
    fun running(models: List<AgentModel>) = models.find {
        if (model == null) it.default else it.id == model
    }

    fun switchTo(model: AgentModel?) =
        ModelChoice(
            model?.id,
            level?.takeIf { id -> model?.thinkingLevels?.any { it.id == id } == true },
            fast && model?.fast == true,
            ultracode,
        )
}

/** Claude Code once listed its own default under this id, so a saved choice can hold it. */
private const val CLAUDE_CODE_DEFAULT = "default"

internal val EntityData.Session.choice
    get() =
        ModelChoice(
            model.takeUnless { agent == "claudecode" && it == CLAUDE_CODE_DEFAULT },
            thinkingLevel,
            fast,
            ultracode,
            contextTier,
        )

internal const val LOST_REPLY = "The connection was lost. The outcome is unknown."

internal fun SessionResult.Failure.displayMessage() =
    when {
        replyLost -> LOST_REPLY
        code == ErrorCodes.UNSUPPORTED -> "The agent does not offer this."
        else -> message
    }

internal class ModelLists(private val machine: MachineSessions) {
    private data class Target(
        val agent: String,
        val session: ComposerState? = null,
        val visit: Int = 0,
    )

    /** The models last used on this connection, the newest first. */
    val recent
        get() = machine.recent

    val machineId
        get() = machine.machineId

    private var targets = emptySet<Target>()
    @Volatile private var source: Connected? = null
    private val pending = mutableMapOf<String, MutableSet<Target>>()
    /** Reads that have to follow the pending one of the same agent, which may be too old. */
    private val next = mutableMapOf<String, ModelsRefresh?>()
    private val results = mutableStateMapOf<String, SessionResult<List<AgentModel>>>()
    private val stale = mutableStateMapOf<String, Unit>()
    private val known = mutableStateMapOf<String, List<AgentModel>>()
    private var events: Job? = null

    suspend fun customAgents(connection: Connected, target: FileTarget) =
        machine.actions.copilotAgents(connection, target)

    /** The models of [agent] as they were last read, which says how to name them until then. */
    fun lastKnown(agent: String) = known[agent].orEmpty()

    fun current(connection: Connected, agent: String) =
        results[agent]?.takeIf {
            machine.connection === connection &&
                connection === source &&
                machine.agents.listed(connection)?.find { it.id == agent }?.models == true
        }

    fun offered(connection: Connected, agent: String) =
        (current(connection, agent) as? SessionResult.Success)?.value

    /** Whether the shown list of [agent] could not be read again since. */
    fun outdated(connection: Connected, agent: String) =
        agent in stale && offered(connection, agent) != null

    fun observe() {
        val connection = machine.connection
        if (connection !== source) {
            source = connection
            targets = emptySet()
            pending.clear()
            next.clear()
            results.clear()
            stale.clear()
            events?.cancel()
            events = connection?.let(::follow)
        }
        if (connection == null) return
        val agents = machine.agents.current(connection)
        val listed = (agents as? SessionResult.Success)?.value.orEmpty()
        val wanted = buildSet {
            machine.composer?.let { owner ->
                owner.live(connection)?.let { add(Target(it.agent, session = owner)) }
            }
            machine.newSession.modelAgent?.let { add(Target(it, visit = machine.newSession.visit)) }
            shelf.mapTo(this) { Target(it, visit = SHELF) }
            held.keys.mapTo(this) { Target(it, visit = HELD) }
        }
            .filterTo(mutableSetOf()) { target ->
                if (agents == null) target in targets
                else listed.any { it.id == target.agent && it.models }
            }
        if (wanted == targets) return
        for ((agent, readers) in pending) {
            readers.retainAll(wanted)
            if (readers.isNotEmpty()) wanted.filterTo(readers) { it.agent == agent }
        }
        val added = wanted - targets
        targets = wanted
        val agentsLeft = wanted.map { it.agent }.toSet()
        results.keys.retainAll(agentsLeft)
        stale.keys.retainAll(agentsLeft)
        for ((agent, readers) in added.groupBy { it.agent }) {
            val opened = readers.any { it.visit == SHELF || it.visit == HELD }
            read(connection, agent, ModelsRefresh.RECENT.takeIf { opened })
        }
    }

    /**
     * The connection reads nothing more while a collector is behind, such as on a busy main thread.
     */
    private val changes =
        machine.link.events
            .filter { it.name == "agents.modelsChanged" || it.name == "agents.setupChanged" }
            .buffer(Channel.UNLIMITED)
            .flowOn(Dispatchers.Unconfined)

    private fun follow(connection: Connected) =
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            changes.collect { event ->
                if (machine.connection !== connection) return@collect
                when (event.name) {
                    "agents.modelsChanged" -> changed(connection, readModelsChange(event.data))
                    "agents.setupChanged" -> {
                        val run = readSetupChange(event.data)
                        if (!run.running) changed(connection, run.agent, run = true)
                    }
                }
            }
        }

    private fun changed(connection: Connected, agent: String, run: Boolean = false) {
        if (!run || !machine.setups.listening) machine.agents.update(connection)
        if (targets.any { it.agent == agent }) readAnew(connection, agent)
    }

    private var shelf = emptySet<String>()

    /**
     * Also reads the models of these agents, such as for the starred models they hold. A list that
     * is known already stays while it is read again.
     */
    fun readAlso(agents: Set<String>) {
        if (agents == shelf) return
        shelf = agents
        observe()
    }

    private val held = mutableMapOf<String, Int>()

    /** Also reads the models of [agent], such as for a settings page, until the returned call. */
    fun hold(agent: String): () -> Unit {
        held[agent] = (held[agent] ?: 0) + 1
        observe()
        return {
            val left = (held[agent] ?: 1) - 1
            if (left == 0) held.remove(agent) else held[agent] = left
            observe()
        }
    }

    /** Looks whether an agent that could not run can by now. */
    fun checkAgents() {
        machine.connection?.let(machine.agents::update)
    }

    fun retry(connection: Connected, agent: String) {
        if (current(connection, agent) !is SessionResult.Failure || agent in pending) return
        results.remove(agent)
        read(connection, agent)
    }

    /** Reads the models of [agent] again, without what the server keeps. */
    fun checkAgain(connection: Connected, agent: String) =
        readAnew(connection, agent, ModelsRefresh.NOW)

    private fun readAnew(connection: Connected, agent: String, refresh: ModelsRefresh? = null) {
        if (agent in pending) next[agent] = refresh ?: next[agent]
        else read(connection, agent, refresh)
    }

    private fun read(connection: Connected, agent: String, refresh: ModelsRefresh? = null) {
        if (agent in pending) return
        pending[agent] = targets.filterTo(mutableSetOf()) { it.agent == agent }
        machine.scope.launch {
            val result = machine.actions.models(connection, agent, refresh)
            if (machine.connection !== connection) return@launch
            val readers = pending.remove(agent).orEmpty()
            if (readers.isNotEmpty()) take(agent, result)
            val again = agent in next
            val how = next.remove(agent)
            if ((again || readers.isEmpty()) && targets.any { it.agent == agent })
                read(connection, agent, how)
        }
    }

    private fun take(agent: String, result: SessionResult<List<AgentModel>>) {
        if (result is SessionResult.Failure && results[agent] is SessionResult.Success) {
            stale[agent] = Unit
            return
        }
        stale.remove(agent)
        results[agent] = result
        if (result is SessionResult.Success) known[agent] = result.value
        if (result is SessionResult.Success) machine.newSession.checkModels(agent, result.value)
    }
}

private const val SHELF = -1
private const val HELD = -2
