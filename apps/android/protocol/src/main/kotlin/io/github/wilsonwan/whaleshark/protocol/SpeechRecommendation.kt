package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The feature of a server that says which speech model suits a person. */
const val SPEECH_RECOMMENDATION = "dictation-recommend"

/** The [model] is null when none on the server's computer suits. */
data class RecommendedModel(val model: String?)

private const val MAX_LANGUAGES = 32
private const val MAX_TAG_LENGTH = 35
private val languageTag = Regex("[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*")

internal fun readRecommendedModel(f: Fields) =
    RecommendedModel(f.orNull("model") { value, path -> readSpeechModelId(value, path) })

/**
 * The [languages] are BCP 47 tags, the most used first. What the protocol does not take is left
 * out.
 */
fun recommendDictation(languages: List<String>) =
    SessionCall(
        SessionMethods.dictationRecommend,
        buildJsonObject {
            val spoken =
                languages
                    .filter { it.length <= MAX_TAG_LENGTH && languageTag.matches(it) }
                    .take(MAX_LANGUAGES)
                    .ifEmpty { listOf("en") }
            put("languages", JsonArray(spoken.map(::JsonPrimitive)))
        },
    )
