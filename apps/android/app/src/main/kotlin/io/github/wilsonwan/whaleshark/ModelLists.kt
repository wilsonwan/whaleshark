package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal data class ModelChoice(
    val model: String? = null,
    val level: String? = null,
    val fast: Boolean = false,
    val ultracode: Boolean = false,
) {
    fun offeredBy(models: List<AgentModel>?): Boolean {
        if (model == null) return level == null && !fast
        val selected = models?.find { it.id == model } ?: return false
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
        )

internal fun SessionResult.Failure.displayMessage() =
    when {
        replyLost -> "The connection was lost. The outcome is unknown."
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
    private val results = mutableStateMapOf<String, SessionResult<List<AgentModel>>>()

    fun current(connection: Connected, agent: String) =
        results[agent]?.takeIf {
            machine.connection === connection &&
                connection === source &&
                machine.agents.agent(connection, agent)?.models == true
        }

    fun offered(connection: Connected, agent: String) =
        (current(connection, agent) as? SessionResult.Success)?.value

    fun observe() {
        val connection = machine.connection
        if (connection !== source) {
            source = connection
            targets = emptySet()
            pending.clear()
            results.clear()
        }
        if (connection == null) return
        val agents = machine.agents.current(connection)
        val listed = (agents as? SessionResult.Success)?.value.orEmpty()
        val next = buildSet {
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
        if (next == targets) return
        for ((agent, readers) in pending) {
            readers.retainAll(next)
            if (readers.isNotEmpty()) next.filterTo(readers) { it.agent == agent }
        }
        val added = next - targets
        targets = next
        results.keys.retainAll(next.map { it.agent }.toSet())
        for (target in added) {
            val known = target.agent in shelf && results[target.agent] is SessionResult.Success
            if (!known) read(connection, target.agent)
        }
    }

    private var shelf = emptySet<String>()

    /**
     * Also reads the models of these agents, such as for the starred models they hold. A list that
     * is known already is not read again.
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

    fun retry(connection: Connected, agent: String) {
        if (current(connection, agent) is SessionResult.Failure) read(connection, agent)
    }

    private fun read(connection: Connected, agent: String) {
        if (agent in pending) return
        results.remove(agent)
        pending[agent] = targets.filterTo(mutableSetOf()) { it.agent == agent }
        machine.scope.launch {
            val result = machine.actions.models(connection, agent)
            if (machine.connection !== connection) return@launch
            val readers = pending.remove(agent).orEmpty()
            if (readers.isNotEmpty()) {
                results[agent] = result
                if (result is SessionResult.Success)
                    machine.newSession.checkModels(agent, result.value)
            } else if (targets.any { it.agent == agent }) read(connection, agent)
        }
    }
}

private const val SHELF = -1
private const val HELD = -2
