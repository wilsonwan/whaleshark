package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement

data class ThinkingLevel(val id: String, val name: String)

data class AgentModel(
    val id: String,
    val name: String,
    val description: String?,
    val default: Boolean,
    val thinkingLevels: List<ThinkingLevel>,
    val defaultThinkingLevel: String?,
    val provider: String? = null,
    val fast: Boolean = false,
    /** Added by a person on this connection rather than listed by the agent. */
    val added: Boolean = false,
)

private fun printable(id: String, max: Int) =
    id.length in 1..max && id.all { it in '!'..'~' && it != '"' && it != '\\' }

internal fun validChoice(model: String?, level: String?) =
    if (model == null) level == null
    else
        printable(model, Limits.MAX_MODEL_ID_LENGTH) &&
            (level == null || printable(level, Limits.MAX_THINKING_LEVEL_ID_LENGTH))

private fun readId(value: JsonElement, path: String, max: Int): String {
    val id = readString(value, path)
    if (!printable(id, max)) invalid(path, "invalid id")
    return id
}

internal fun readModelId(value: JsonElement, path: String) =
    readId(value, path, Limits.MAX_MODEL_ID_LENGTH)

internal fun readLevelId(value: JsonElement, path: String) =
    readId(value, path, Limits.MAX_THINKING_LEVEL_ID_LENGTH)

internal fun readModels(result: Fields): List<AgentModel> {
    val models =
        result.list("models", max = Limits.MAX_MODELS) { model ->
            val levels =
                model.list("thinkingLevels", max = Limits.MAX_THINKING_LEVELS) {
                    ThinkingLevel(
                        readLevelId(it.required("id"), it.at("id")),
                        it.text("name", Limits.MAX_THINKING_LEVEL_NAME_LENGTH),
                    )
                }
            if (levels.distinctBy { it.id }.size != levels.size)
                invalid(model.at("thinkingLevels"), "duplicate level id")
            val level = model.orNull("defaultThinkingLevel", ::readLevelId)
            if (level != null && levels.none { it.id == level })
                invalid(model.at("defaultThinkingLevel"), "expected an offered level")
            AgentModel(
                readModelId(model.required("id"), model.at("id")),
                model.text("name", Limits.MAX_MODEL_NAME_LENGTH),
                model.orNull("description") { v, path ->
                    readText(v, path, Limits.MAX_MODEL_DESCRIPTION_LENGTH)
                },
                model.boolean("default"),
                levels,
                level,
                model.optional("provider") { v, path ->
                    readText(v, path, Limits.MAX_MODEL_NAME_LENGTH)
                },
                "fast" in model.json && model.boolean("fast"),
                "added" in model.json && model.boolean("added"),
            )
        }
    if (models.distinctBy { it.id }.size != models.size)
        invalid(result.at("models"), "duplicate model id")
    if (models.count { it.default } > 1) invalid(result.at("models"), "multiple default models")
    return models
}
