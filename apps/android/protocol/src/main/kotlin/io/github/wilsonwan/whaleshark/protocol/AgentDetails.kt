package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * What a person chose for an agent beside its [AgentPreference]. A null [name] is the usual one and
 * a null [colour] the usual look. [removed] says that the person took the agent out of the list on
 * this computer. It counts only while the agent is also off.
 */
data class AgentDetail(
    val name: String? = null,
    val colour: String? = null,
    val removed: Boolean = false,
) {
    internal fun json() = buildJsonObject {
        name?.let { put("name", it) }
        colour?.let { put("colour", it) }
        if (removed) put("removed", true)
    }
}

/** Limits the server sets on `agentDetails`. */
object AgentDetailLimits {
    /** In characters, not in UTF-16 units. */
    const val MAX_NAME_LENGTH = 40
    const val MAX_AGENTS = 64
    /** Encoded. */
    const val MAX_BYTES = 8 * 1024
}

/** A colour an app offers for an agent. A person may choose any other. */
data class AgentColour(val name: String, val value: String)

val agentColours =
    listOf(
        AgentColour("Red", "#d14343"),
        AgentColour("Orange", "#d4692a"),
        AgentColour("Amber", "#b57f0e"),
        AgentColour("Lime", "#7a9420"),
        AgentColour("Green", "#2e9457"),
        AgentColour("Teal", "#1c9488"),
        AgentColour("Sky", "#2a8fc4"),
        AgentColour("Blue", "#3a6fe0"),
        AgentColour("Violet", "#7757dc"),
        AgentColour("Purple", "#a24fc8"),
        AgentColour("Pink", "#cf4a8f"),
        AgentColour("Grey", "#6e7683"),
    )

private val colour = Regex("#[0-9a-f]{6}")

/** Whether the server takes [value] as the colour of an agent. */
fun validAgentColour(value: String) = colour.matches(value)

/** Whether the server takes [value] as the name of an agent. */
fun validAgentName(value: String) =
    value.isNotEmpty() &&
        value == value.trim() &&
        value.none(Char::isISOControl) &&
        value.codePointCount(0, value.length) <= AgentDetailLimits.MAX_NAME_LENGTH

private fun validAgent(id: String) = agentId.matches(id) && id.length <= Limits.MAX_AGENT_ID_LENGTH

private fun Map<String, AgentDetail>.withoutEmpty() = filterValues { it != AgentDetail() }

internal fun agentDetailsJson(details: Map<String, AgentDetail>) =
    JsonObject(details.withoutEmpty().mapValues { it.value.json() })

/** Fails when the server would refuse these details. */
fun checkAgentDetails(details: Map<String, AgentDetail>) {
    require(details.withoutEmpty().size <= AgentDetailLimits.MAX_AGENTS)
    require(details.keys.all(::validAgent))
    for (detail in details.values) {
        require(detail.name == null || validAgentName(detail.name))
        require(detail.colour == null || validAgentColour(detail.colour))
    }
    require(
        agentDetailsJson(details).toString().encodeToByteArray().size <= AgentDetailLimits.MAX_BYTES
    ) {
        "expected at most ${AgentDetailLimits.MAX_BYTES} bytes"
    }
}

private fun JsonObject.text(key: String, valid: (String) -> Boolean) =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(valid)

private fun readAgentDetail(value: JsonObject) =
    AgentDetail(
        value.text("name", ::validAgentName),
        value.text("colour", ::validAgentColour),
        value["removed"] == JsonPrimitive(true),
    )

/** Leaves out what this version cannot read, so that the other settings are still read. */
internal fun readAgentDetails(value: JsonElement): Map<String, AgentDetail> =
    (value as? JsonObject)
        .orEmpty()
        .filterKeys(::validAgent)
        .mapNotNull { (agent, detail) ->
            (detail as? JsonObject)?.let { agent to readAgentDetail(it) }
        }
        .toMap()
        .withoutEmpty()

/** The names and colours that the [parts] have. What was removed stays as it is [now]. */
internal fun agentDetailsOf(
    parts: Map<String, JsonElement>,
    now: Map<String, AgentDetail>,
): JsonObject {
    val looks =
        parts
            .toSortedMap()
            .filterKeys(::validAgent)
            .mapNotNull { (agent, value) ->
                val look = value as? JsonObject ?: return@mapNotNull null
                val read = readAgentDetail(look)
                val whole =
                    (read.name != null || "name" !in look) &&
                        (read.colour != null || "colour" !in look)
                if (whole) agent to read else null
            }
            .toMap()
    return agentDetailsJson(
        (now.keys + looks.keys)
            .associateWith { agent ->
                (looks[agent] ?: AgentDetail()).copy(removed = now[agent]?.removed == true)
            }
            .withoutEmpty()
            .entries
            .take(AgentDetailLimits.MAX_AGENTS)
            .associate { it.toPair() }
    )
}
