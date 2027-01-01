package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val MODEL_COMPARISON = "model-comparison"

data class ModelComparison(val id: String, val agent: String, val model: String)

data class ComparisonChoice(
    val agent: String,
    val model: String,
    val mode: PermissionMode? = null,
    val thinkingLevel: String? = null,
    val fast: Boolean = false,
)

data class ComparisonFailure(val code: String, val message: String)

data class ComparisonEntry(val state: String, val session: String?, val error: ComparisonFailure?)

data class ComparisonResult(val results: List<ComparisonEntry>)

internal fun readComparison(f: Fields): ModelComparison {
    val id = f.string("id")
    val agent = f.text("agent", Limits.MAX_AGENT_ID_LENGTH)
    val model = f.string("model")
    if (!serverId.matches(id.lowercase())) invalid(f.at("id"), "expected a comparison UUID")
    if (!agentId.matches(agent)) invalid(f.at("agent"), "expected an agent id")
    if (!validModelId(model)) invalid(f.at("model"), "expected a model id")
    return ModelComparison(id, agent, model)
}

internal fun readComparisonResult(f: Fields) =
    ComparisonResult(
        f.list("results", min = 2, max = 4) { row ->
            val state = row.string("state")
            if (state !in setOf("started", "not-started", "not-sent"))
                invalid(row.at("state"), "unknown comparison outcome")
            val session =
                if (state == "not-started") null
                else row.text("session", Limits.MAX_ENTITY_ID_LENGTH)
            val error =
                if (state == "started") null
                else
                    row.fields("error").let {
                        ComparisonFailure(it.string("code"), it.string("message"))
                    }
            ComparisonEntry(state, session, error)
        }
    )

fun startComparison(
    key: String,
    project: String,
    base: Base,
    text: String,
    choices: List<ComparisonChoice>,
): SessionCall<ComparisonResult> {
    require(serverId.matches(key.lowercase()))
    require(validMessage(text))
    require(
        choices.size in 2..4 && choices.distinctBy { it.agent to it.model }.size == choices.size
    )
    return SessionCall(
        SessionMethods.startComparison,
        buildJsonObject {
            put("key", key)
            put("project", entityId(project))
            put("base", base.json())
            put("text", text)
            put(
                "choices",
                JsonArray(
                    choices.map {
                        val start =
                            startSession(
                                project,
                                it.agent,
                                it.mode,
                                it.model,
                                it.thinkingLevel,
                                it.fast,
                            )
                        JsonObject(start.params - "project")
                    }
                ),
            )
        },
    )
}
