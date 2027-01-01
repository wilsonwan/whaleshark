package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val noFields = JsonObject(emptyMap())

/**
 * A model added to an agent by its id. A null [name] shows the id. [others] has the fields this
 * version does not know, which are saved as they came.
 */
data class AddedModel(
    val id: String,
    val name: String? = null,
    val others: JsonObject = noFields,
)

/**
 * How one agent is set up on a connection. [hidden] models are left out of pickers except where a
 * session already uses one; [order] comes before the agent's own order; a null [startWith] is the
 * agent's own model. With [only], pickers have just those models, and none the agent adds later.
 * The server keeps [only] in a setting beside this one, `onlyModels`. [others] has the fields this
 * version does not know, such as the agent's variables, which are saved as they came.
 */
data class AgentPreference(
    val off: Boolean = false,
    val hidden: List<String> = emptyList(),
    val order: List<String> = emptyList(),
    val added: List<AddedModel> = emptyList(),
    val startWith: String? = null,
    val only: List<String>? = null,
    val others: JsonObject = noFields,
) {
    val empty
        get() = this == AgentPreference()

    fun shows(model: String) = model !in hidden && (only == null || model in only)

    internal fun json(): JsonObject = buildJsonObject {
        others.forEach(::put)
        if (off) put("off", true)
        if (hidden.isNotEmpty()) put("hidden", buildJsonArray { hidden.forEach { add(it) } })
        if (order.isNotEmpty()) put("order", buildJsonArray { order.forEach { add(it) } })
        if (added.isNotEmpty())
            put(
                "added",
                buildJsonArray {
                    added.forEach { model ->
                        add(
                            buildJsonObject {
                                model.others.forEach(::put)
                                put("id", model.id)
                                model.name?.let { put("name", it) }
                            }
                        )
                    }
                },
            )
        startWith?.let { put("startWith", it) }
    }
}

/** Limits the server sets on `agentPreferences`. */
object AgentPreferenceLimits {
    const val MAX_PREFERRED_MODELS = 100
    const val MAX_ADDED_MODELS = 20
    /** Encoded, so that settings stay within one frame. */
    const val MAX_BYTES = 16 * 1024
    const val MAX_ONLY_MODELS = 500
    const val MAX_ONLY_BYTES = 32 * 1024
}

internal fun agentPreferencesJson(preferences: Map<String, AgentPreference>) = buildJsonObject {
    for ((agent, preference) in preferences) {
        require(agentId.matches(agent) && agent.length <= Limits.MAX_AGENT_ID_LENGTH)
        if (!preference.copy(only = null).empty) put(agent, preference.json())
    }
}

/** What changing one agent's preference changes, as [SettingsChange.changed] names it. */
fun changedEntries(
    agent: String,
    before: AgentPreference,
    after: AgentPreference,
): Map<String, List<String>> = buildMap {
    val from = before.json()
    val to = after.json()
    val fields = (from.keys + to.keys).filter { from[it] != to[it] }
    put("agentPreferences", fields.map { "$agent/$it" })
    if (before.only != after.only) put("onlyModels", listOf(agent))
}

/** Fails when the server would refuse these preferences. */
fun checkAgentPreferences(preferences: Map<String, AgentPreference>) {
    for (preference in preferences.values) {
        require(preference.hidden.size <= AgentPreferenceLimits.MAX_PREFERRED_MODELS)
        require(preference.order.size <= AgentPreferenceLimits.MAX_PREFERRED_MODELS)
        require(preference.added.size <= AgentPreferenceLimits.MAX_ADDED_MODELS)
        require(preference.added.distinctBy { it.id }.size == preference.added.size)
        val ids = preference.hidden + preference.order + preference.added.map { it.id }
        require(ids.all { validModelId(it) })
        require(preference.startWith == null || validModelId(preference.startWith))
        require(preference.added.all { (it.name?.length ?: 0) <= Limits.MAX_MODEL_NAME_LENGTH })
    }
    require(
        agentPreferencesJson(preferences).toString().encodeToByteArray().size <=
            AgentPreferenceLimits.MAX_BYTES
    ) {
        "expected at most ${AgentPreferenceLimits.MAX_BYTES} bytes"
    }
}

/** The lists of the agents that are limited to some models. */
fun onlyModels(preferences: Map<String, AgentPreference>): Map<String, List<String>> = buildMap {
    for ((agent, preference) in preferences) preference.only?.let { put(agent, it) }
}

internal fun onlyModelsJson(lists: Map<String, List<String>>) = buildJsonObject {
    for ((agent, ids) in lists) put(agent, buildJsonArray { ids.forEach { add(it) } })
}

/** Fails when the server would refuse these lists. */
fun checkOnlyModels(lists: Map<String, List<String>>) {
    for ((agent, ids) in lists) {
        require(agentId.matches(agent) && agent.length <= Limits.MAX_AGENT_ID_LENGTH)
        require(ids.size <= AgentPreferenceLimits.MAX_ONLY_MODELS && ids.all { validModelId(it) })
    }
    require(
        onlyModelsJson(lists).toString().encodeToByteArray().size <=
            AgentPreferenceLimits.MAX_ONLY_BYTES
    ) {
        "expected at most ${AgentPreferenceLimits.MAX_ONLY_BYTES} bytes"
    }
}

internal fun readOnlyModels(value: JsonElement, path: String): Map<String, List<String>> =
    readObject(value, path).mapValues { (agent, ids) ->
        val at = "$path.$agent"
        if (!agentId.matches(agent) || agent.length > Limits.MAX_AGENT_ID_LENGTH)
            invalid(at, "invalid agent id")
        val list = readArray(ids, at)
        if (list.size > AgentPreferenceLimits.MAX_ONLY_MODELS)
            invalid(at, "unexpected number of entries")
        list.mapIndexed { i, id -> readModelId(id, "$at[$i]") }
    }

/** The preferences with each agent's list in its place. */
internal fun Map<String, AgentPreference>.limitedTo(lists: Map<String, List<String>>) =
    this + lists.mapValues { (agent, ids) -> (this[agent] ?: AgentPreference()).copy(only = ids) }

fun validModelId(id: String) = validChoice(id, null)

private fun readModelIds(data: Fields, key: String) =
    data.optional(key) { value, path ->
        val list = readArray(value, path)
        if (list.size > AgentPreferenceLimits.MAX_PREFERRED_MODELS)
            invalid(path, "unexpected number of entries")
        list.mapIndexed { i, id -> readModelId(id, "$path[$i]") }
    } ?: emptyList()

private fun readAgentPreference(data: Fields): AgentPreference {
    data.environment()
    val added =
        if ("added" in data.json)
            data.list("added", max = AgentPreferenceLimits.MAX_ADDED_MODELS) { model ->
                AddedModel(
                    readModelId(model.required("id"), model.at("id")),
                    model.optional("name") { value, path ->
                        readText(value, path, Limits.MAX_MODEL_NAME_LENGTH)
                    },
                    model.without("id", "name"),
                )
            }
        else emptyList()
    if (added.distinctBy { it.id }.size != added.size) invalid(data.at("added"), "duplicate id")
    return AgentPreference(
        off = data.optional("off", ::readBoolean) ?: false,
        hidden = readModelIds(data, "hidden"),
        order = readModelIds(data, "order"),
        added = added,
        startWith = data.nullable("startWith", ::readModelId),
        others = data.without("off", "hidden", "order", "added", "startWith"),
    )
}

internal fun readAgentPreferences(value: JsonElement, path: String): Map<String, AgentPreference> =
    readObject(value, path).mapValues { (agent, preference) ->
        val at = "$path.$agent"
        if (!agentId.matches(agent) || agent.length > Limits.MAX_AGENT_ID_LENGTH)
            invalid(at, "invalid agent id")
        readAgentPreference(Fields(readObject(preference, at), at))
    }
