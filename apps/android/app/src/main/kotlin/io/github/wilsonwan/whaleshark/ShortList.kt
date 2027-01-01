package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.ThinkingLevel
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** A model of an agent. A null [model] is the agent's own default, when its list marks none. */
internal data class ModelRef(val agent: String, val model: String?)

/** What the order of the short list follows, taken when the sheet opens. */
internal data class ShortListBasis(
    val current: ModelRef?,
    val starred: List<ModelRef>,
    val recent: List<ModelRef>,
)

private const val SHORT_LIST = 4
private const val LONGEST_SHORT_LIST = 6

/**
 * The current model, then the starred ones, then the last ones used, then [others] until there are
 * four. The current one and the stars may take up to six rows. The current one needs no offer.
 */
internal fun shortList(
    basis: ShortListBasis,
    others: List<ModelRef>,
    offered: (ModelRef) -> Boolean,
): List<ModelRef> {
    val kept = (listOfNotNull(basis.current) + basis.starred.filter(offered)).distinct()
    if (kept.size >= SHORT_LIST) return kept.take(LONGEST_SHORT_LIST)
    return (kept + basis.recent.filter(offered) + others).distinct().take(SHORT_LIST)
}

/** The model that runs, or null while the sheet stands for no choice, such as "Automatic". */
internal fun AgentChoices.current(running: Running): ModelRef? =
    agentId
        ?.takeIf { chosen && !blockedAgent }
        ?.let { ModelRef(it, running.model?.id ?: running.wanted) }

internal fun AgentChoices.shortListBasis(current: ModelRef?, recent: List<UsedModel>) =
    ShortListBasis(
        current,
        stars?.models.orEmpty().map { ModelRef(it.agent, it.model) },
        recent.map { ModelRef(it.agent, it.model) },
    )

/** Whether the picker lists the agent and it can run. */
internal fun AgentChoices.usable(agent: String) =
    !preferences.off(agent) && agents.any { it.id == agent && it.state == AgentState.READY }

/** What the picker lists for the agent, with [keep] even when hidden. Null while not known. */
internal fun AgentChoices.modelsOf(agent: String, keep: String? = null): List<AgentModel>? =
    connection
        ?.let { lists.current(it, agent) as? SessionResult.Success }
        ?.let { pickerModels(it.value, preferenceFor(agent), keep) }

/** A model of a list that is not read yet counts as offered. */
private fun AgentChoices.offers(ref: ModelRef, hidden: Boolean) =
    usable(ref.agent) &&
        modelsOf(ref.agent, ref.model.takeIf { hidden })?.any { it.id == ref.model } != false

internal fun AgentChoices.shortList(basis: ShortListBasis): List<ModelRef> {
    val starred = basis.starred.toSet()
    val agent = agent?.id
    val own = agent?.takeIf(::usable)?.let { id -> modelsOf(id)?.map { ModelRef(id, it.id) } }
    return shortList(basis, own.orEmpty()) { offers(it, hidden = it in starred) }
}

/** What choosing the [model] of the agent in use would set. */
internal fun AgentChoices.pick(model: AgentModel?) =
    when {
        model == null -> ModelChoice()
        starting -> ModelChoice(model.id, ultracode = choice.ultracode)
        else -> choice.switchTo(model)
    }

/** The level [model] would start with when it is picked. */
internal fun AgentChoices.startLevel(agent: String, model: AgentModel): ThinkingLevel? {
    val level = if (agent == this.agent?.id) pick(model).level else null
    return model.thinkingLevels.find { it.id == (level ?: model.defaultThinkingLevel) }
}

/** The name of a model that its agent may not list, or not yet. */
internal fun AgentChoices.nameOf(ref: ModelRef): String {
    val listed = modelsOf(ref.agent, ref.model).orEmpty()
    val name =
        if (ref.model == null) listed.find { it.default }?.name ?: AGENT_DEFAULT
        else
            listed.find { it.id == ref.model }?.name
                ?: stars?.models?.find { it.agent == ref.agent && it.model == ref.model }?.name
                ?: lists.recent.find { it.agent == ref.agent && it.model == ref.model }?.name
                ?: ref.model
    return name.oneLine()
}

internal fun AgentChoices.agentName(agent: String) =
    agents.find { it.id == agent }?.displayName?.oneLine() ?: agent.oneLine()

internal const val ULTRACODE_LINE = "For big tasks: more agents at once"

internal fun fastModeLine(agent: String?) =
    when (agent) {
        "claudecode" -> "Quicker answers, paid from usage credits"
        "pi" -> "Faster answers may cost more"
        "codex" -> "Quicker answers, uses more of your limit"
        else -> "Quicker answers, costs more"
    }
