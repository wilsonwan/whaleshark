package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.AddedModel
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentDetail
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentPreference
import io.github.wilsonwan.whaleshark.protocol.AgentPreferenceLimits
import io.github.wilsonwan.whaleshark.protocol.CHANGED_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FOLDER_AGENTS
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.SettingsScope
import io.github.wilsonwan.whaleshark.protocol.changedEntries
import io.github.wilsonwan.whaleshark.protocol.checkAgentDetails
import io.github.wilsonwan.whaleshark.protocol.checkAgentPreferences
import io.github.wilsonwan.whaleshark.protocol.checkOnlyModels
import io.github.wilsonwan.whaleshark.protocol.onlyModels
import io.github.wilsonwan.whaleshark.protocol.validModelId
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal const val ADDED_GROUP = "Added by you"

/** The group a model is listed under: its provider, [ADDED_GROUP] for an added one, else none. */
internal val AgentModel.group
    get() = provider ?: ADDED_GROUP.takeIf { added }

internal fun Map<String, AgentPreference>?.off(agent: String) = this?.get(agent)?.off == true

internal fun MachineSessions.folderPreferences(
    folder: EntityData.Project?
): Map<String, AgentPreference>? {
    val current = agentPreferences.current
    if (folder == null || connection?.features?.contains(FOLDER_AGENTS) != true) return current
    if (folder.agentOverrides.isEmpty()) return current
    val result = current.orEmpty().toMutableMap()
    for ((id, enabled) in folder.agentOverrides) {
        if (!agentPreferences.removed(id)) result[id] = agentPreferences.of(id).copy(off = !enabled)
    }
    return result
}

internal fun MachineSessions.blocksMessages(project: String, agent: String): Boolean {
    val folder = shownDirectory().project(project) ?: return false
    return connection?.features?.contains(FOLDER_AGENTS) == true &&
        !folder.withoutFolder &&
        folder.agentOverrides[agent] == false
}

internal fun MachineSessions.offInFolder(project: String, agent: String): Boolean {
    val folder = shownDirectory().project(project) ?: return false
    return connection?.features?.contains(FOLDER_AGENTS) == true &&
        !folder.withoutFolder &&
        folderPreferences(folder).off(agent)
}

/** The agents without those turned off, though [keep] stays. */
internal fun offeredAgents(
    agents: List<Agent>,
    preferences: Map<String, AgentPreference>?,
    keep: String?,
) = agents.filter { it.id == keep || !preferences.off(it.id) }

/**
 * The models with the saved order applied inside each group. Groups stay where the agent first
 * lists them, and models the order does not name follow those it does in the agent's order.
 */
internal fun orderedModels(models: List<AgentModel>, order: List<String>): List<AgentModel> {
    val groups = models.map { it.group }.distinct()
    val rank = order.withIndex().associate { it.value to it.index }
    return models
        .withIndex()
        .sortedWith(
            compareBy(
                { groups.indexOf(it.value.group) },
                { rank[it.value.id] ?: (order.size + it.index) },
            )
        )
        .map { it.value }
}

/**
 * The listed models as the saved preference has them: models added since the list was read follow
 * it, and those removed since are left out. An added model takes the provider of the listed models
 * whose ids share its prefix before a slash, when they agree on one.
 */
internal fun withAdded(
    models: List<AgentModel>,
    preference: AgentPreference?,
    picker: Boolean = false,
): List<AgentModel> {
    if (preference == null) return models
    val added = preference.added.associateBy { it.id }
    val kept =
        models.mapNotNullTo(mutableListOf()) { model ->
            if (!model.added) model
            else added[model.id]?.let { model.copy(name = it.name ?: it.id) }
        }
    if (picker && models.size == ProtocolLimits.MAX_MODELS) return kept
    val listed = kept.map { it.id }.toSet()
    val missing = preference.added.filter { it.id !in listed }
    while (kept.size + missing.size > ProtocolLimits.MAX_MODELS) {
        kept.removeAt(kept.indexOfLast { !it.default && it.id !in added })
    }
    return kept +
        missing.map {
            AgentModel(
                it.id,
                it.name ?: it.id,
                null,
                false,
                emptyList(),
                null,
                sharedProvider(models, it.id),
                added = true,
            )
        }
}

private fun sharedProvider(models: List<AgentModel>, id: String): String? {
    val slash = id.indexOf('/')
    if (slash <= 0) return null
    val prefix = id.take(slash + 1)
    return models
        .filter { !it.added && it.id.startsWith(prefix) }
        .map { it.provider }
        .distinct()
        .singleOrNull()
}

/** What a picker lists: the saved order, without hidden models other than [keep]. */
internal fun pickerModels(
    models: List<AgentModel>,
    preference: AgentPreference?,
    keep: String?,
): List<AgentModel> {
    if (preference == null) return models
    val available = withAdded(models, preference, picker = true)
    return orderedModels(available, preference.order).filter {
        it.id == keep || preference.shows(it.id)
    }
}

/** The model a switch to the agent picks: the saved one while listed, else the agent's own. */
internal fun startingModel(models: List<AgentModel>, preference: AgentPreference?) =
    models.find { it.id == preference?.startWith }
        ?: models.find { it.default }
        ?: models.firstOrNull()

internal fun AgentPreference.shown(ids: List<String>, show: Boolean): AgentPreference {
    val next = if (show) hidden - ids.toSet() else (hidden + ids).distinct()
    return copy(
        hidden = next.take(AgentPreferenceLimits.MAX_PREFERRED_MODELS),
        only =
            only?.let { list ->
                if (show) (list + ids).distinct().take(AgentPreferenceLimits.MAX_ONLY_MODELS)
                else list - ids.toSet()
            },
    )
}

/** Shows every model, those the agent adds later too. */
internal fun AgentPreference.shownAll() = copy(hidden = emptyList(), only = null)

/** Moves a model [step] places inside its group; null when it cannot move that way. */
internal fun AgentPreference.moved(
    models: List<AgentModel>,
    id: String,
    step: Int,
): AgentPreference? {
    val ordered = orderedModels(models, order).toMutableList()
    val at = ordered.indexOfFirst { it.id == id }
    val other = ordered.getOrNull(at + step)
    if (at < 0 || other == null || other.group != ordered[at].group) return null
    ordered[at + step] = ordered[at]
    ordered[at] = other
    return copy(order = ordered.map { it.id }.take(AgentPreferenceLimits.MAX_PREFERRED_MODELS))
}

internal sealed interface Adding {
    data class Added(val preference: AgentPreference) : Adding

    data class Refused(val reason: String) : Adding
}

/** Adds a model by id, refusing an id the agent lists or that was added already. */
internal fun AgentPreference.adding(listed: List<AgentModel>, id: String, name: String): Adding {
    val trimmed = id.trim()
    val named = name.trim()
    return when {
        trimmed.isEmpty() -> Adding.Refused("Enter the model's id.")
        !validModelId(trimmed) ->
            Adding.Refused(
                "Use an id without spaces or quotes, of " +
                    "${ProtocolLimits.MAX_MODEL_ID_LENGTH} characters at most."
            )
        named.length > ProtocolLimits.MAX_MODEL_NAME_LENGTH ->
            Adding.Refused(
                "Use a name of ${ProtocolLimits.MAX_MODEL_NAME_LENGTH} characters at most."
            )
        added.any { it.id == trimmed } -> Adding.Refused("You already added this model.")
        listed.any { it.id == trimmed && !it.added } ->
            Adding.Refused("The agent already lists this model.")
        added.size >= AgentPreferenceLimits.MAX_ADDED_MODELS ->
            Adding.Refused(
                "You can add up to ${AgentPreferenceLimits.MAX_ADDED_MODELS} models to an agent."
            )
        else ->
            Adding.Added(
                copy(
                    added = added + AddedModel(trimmed, named.ifEmpty { null }),
                    hidden = hidden - trimmed,
                    only = only?.plus(trimmed),
                )
            )
    }
}

internal fun AgentPreference.renamed(id: String, name: String): AgentPreference {
    val named = name.trim().take(ProtocolLimits.MAX_MODEL_NAME_LENGTH).ifEmpty { null }
    return copy(added = added.map { if (it.id == id) it.copy(name = named) else it })
}

internal fun AgentPreference.removed(id: String) =
    copy(
        added = added.filter { it.id != id },
        hidden = hidden - id,
        only = only?.minus(id),
        order = order - id,
        startWith = startWith.takeIf { it != id },
    )

private fun plural(count: Int, one: String, many: String) =
    "$count ${if (count == 1) one else many}"

internal fun modelsSummary(models: Int, shown: Int, favourites: Int) =
    listOf(
            plural(models, "model", "models"),
            "$shown shown",
            plural(favourites, "favourite", "favourites"),
        )
        .joinToString(", ")

internal enum class AgentPower {
    ON,
    OFF,
    REMOVED,
}

/**
 * How the agents of one connection are set up, which the server keeps for every device. Changes
 * show at once and are saved in order; a change made before the last one is saved builds on it.
 */
internal class AgentPreferenceStore(private val machine: MachineSessions) {
    private var pending by mutableStateOf<Map<String, AgentPreference>?>(null)
    private var pendingDetails by mutableStateOf<Map<String, AgentDetail>?>(null)
    private var sent = 0

    var failure by mutableStateOf<String?>(null)
        private set

    /** Null while the server keeps none, such as an older one. */
    val current: Map<String, AgentPreference>?
        get() = pending ?: machine.serverSettings.current?.agentPreferences

    fun of(agent: String) = current?.get(agent) ?: AgentPreference()

    /** Names, colours and what was removed. Null for a server that keeps none. */
    val details: Map<String, AgentDetail>?
        get() = pendingDetails ?: machine.serverSettings.current?.agentDetails

    fun detail(agent: String) = details?.get(agent) ?: AgentDetail()

    /** Whether the person took the agent out of the list on this computer. */
    fun removed(agent: String) = detail(agent).removed && current.off(agent)

    /** Saves another name or colour for all of the person's computers. */
    fun look(agent: String, change: (AgentDetail) -> AgentDetail) =
        change(agent, detail = change) { it }

    /**
     * Turns the agent on or off, or removes it, which is off too. Turned on or off, it is no
     * removed one any more, also where an older app had turned a removed one on.
     */
    fun turn(
        agent: String,
        to: AgentPower,
        scope: SettingsScope? = null,
        onSaved: () -> Unit = {},
    ) =
        change(
            agent,
            scope,
            onSaved,
            detail = { it.copy(removed = to == AgentPower.REMOVED) },
        ) {
            it.copy(off = to != AgentPower.ON)
        }

    val name
        get() = machine.name

    val saving: Boolean
        get() = pending != null

    fun change(
        agent: String,
        scope: SettingsScope? = null,
        onSaved: () -> Unit = {},
        onFailure: (String) -> Unit = { failure = it },
        detail: ((AgentDetail) -> AgentDetail)? = null,
        change: (AgentPreference) -> AgentPreference?,
    ) {
        val all = current ?: return
        val connection = machine.connection
        if (connection == null) {
            onFailure("Not connected to ${machine.name}.")
            return
        }
        val before = all[agent] ?: AgentPreference()
        val next = change(before) ?: return
        val preferences = if (next.empty) all - agent else all + (agent to next)
        val looks = details
        val nextDetail = detail(agent).let { detail?.invoke(it) ?: it }
        val details =
            looks
                ?.takeIf { nextDetail != detail(agent) }
                ?.let {
                    if (nextDetail == AgentDetail()) it - agent else it + (agent to nextDetail)
                }
        val changesModels = next != before || detail == null
        if (!changesModels && details == null) return onSaved()
        try {
            details?.let(::checkAgentDetails)
            checkAgentPreferences(preferences)
            checkOnlyModels(onlyModels(preferences))
        } catch (_: IllegalArgumentException) {
            onFailure("This is more than the server keeps for its agents.")
            return
        }
        failure = null
        pending = preferences
        if (details != null) pendingDetails = details
        val lists = onlyModels(preferences).takeIf { it != onlyModels(all) }
        val mine = ++sent
        machine.scope.launch {
            val result =
                machine.actions.write(connection) {
                    changeSettings(
                        SettingsChange(
                            scope =
                                scope.takeIf {
                                    details == null &&
                                        machine.serverSettings.current?.onlyHere != null
                                },
                            agentPreferences = preferences.takeIf { changesModels },
                            onlyModels = lists,
                            agentDetails = details,
                            changed = buildMap {
                                    if (changesModels && CHANGED_SETTINGS in connection.features)
                                        putAll(changedEntries(agent, before, next))
                                    if (details != null) put("agentDetails", listOf(agent))
                                }
                                    .ifEmpty { null },
                        )
                    )
                }
            if (result !is SessionResult.Success)
                onFailure(
                    (result as? SessionResult.Failure)?.displayMessage()
                        ?: "Not connected to ${machine.name}."
                )
            if (mine == sent) {
                pending = null
                pendingDetails = null
            }
            if (result is SessionResult.Success) onSaved()
        }
    }
}
