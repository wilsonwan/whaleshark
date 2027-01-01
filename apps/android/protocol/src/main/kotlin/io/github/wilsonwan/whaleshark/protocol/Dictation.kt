package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

data class DictationContext(val before: String, val after: String)

data class DictationState(
    val model: String,
    val models: List<DictationModel>,
    val dictating: Boolean,
    val cleanUp: Boolean?,
    val provider: String,
    val engineFailure: String?,
    /** The cloud providers this server offers, empty on a server without cloud dictation. */
    val cloud: List<CloudProvider> = emptyList(),
    /** Where the custom provider is, or null until the person sets it. */
    val customAddress: String? = null,
    /** Whether the models run on a GPU, which decides the speed that counts. */
    val onGpu: Boolean = false,
    val cleanUpInstructions: String? = null,
    val correctionPhrase: String? = null,
    val device: String = "auto",
    val engine: String = "stopped",
    val engineBusy: Boolean = false,
    val language: String? = null,
    val translateToEnglish: Boolean = false,
    val filterSilence: Boolean = true,
    val removeFillers: Boolean = true,
    val liveText: Boolean = true,
    val unloadAfterMinutes: Int? = 15,
)

/**
 * [model] is null until the person sets one, which only the custom provider needs. [keyBorrowed]
 * says that the key is the one from reading aloud.
 */
data class CloudProvider(
    val id: String,
    val model: String?,
    val keySet: Boolean,
    val consented: Boolean,
    val keyBorrowed: Boolean = false,
)

/** The cloud providers in the order the protocol lists them. */
val cloudProviders = listOf("openai", "xai", "groq", "openrouter", "custom")

/**
 * What the publisher of a model measured on a computer of its own: wrong words in a hundred, and
 * the seconds of speech turned into text in one second.
 */
data class ModelMeasures(val wordErrors: Double, val cpuSpeed: Double, val gpuSpeed: Double)

data class DictationModel(
    val id: String,
    val name: String,
    val bytes: Long,
    /** In words, such as `14 languages`. */
    val languages: String,
    val download: DictationDownload,
    /** Null from an older server, and for a model nobody measured. */
    val measured: ModelMeasures? = null,
    val languageCodes: List<String> = emptyList(),
    val canTranslateToEnglish: Boolean = false,
    val liveText: Boolean = false,
)

data class DictationDownload(
    val state: String,
    val received: Long = 0,
    val total: Long = 0,
    val message: String? = null,
)

data class DictationBegin(val dictation: String, val model: String, val liveText: Boolean)

data class DictationCleanUp(
    val revised: Long,
    val unchanged: Long,
    val discarded: Long,
    val skipped: Long,
    val failure: String?,
)

sealed interface DictationEvent : KnownEvent {
    data class Changed(val state: DictationState) : DictationEvent

    sealed interface Recording : DictationEvent {
        val dictation: String
    }

    data class Text(override val dictation: String, val piece: Long, val text: String) : Recording

    data class Cleaning(override val dictation: String) : Recording

    data class Revised(override val dictation: String, val piece: Long, val text: String) :
        Recording

    data class Preview(
        override val dictation: String,
        val piece: Long,
        val committed: String,
        val tentative: String,
    ) : Recording

    data class Notice(override val dictation: String, val text: String) : Recording

    data class Ended(
        override val dictation: String,
        val reason: String,
        val message: String?,
        val cleanUp: DictationCleanUp?,
        val replacement: String? = null,
    ) : Recording
}

/** In Unicode code points. */
const val MAX_CUSTOM_ADDRESS_LENGTH = 2048
const val DICTATION_OPTIONS = "dictation-options"
private val languageCode = Regex("[a-z]{2,3}")
val unloadDelays = listOf(0, 2, 5, 10, 15, 60)

private fun Fields.flag(key: String, default: Boolean) =
    optional(key) { _, _ -> boolean(key) } ?: default

private val recordingId = Regex("[A-Za-z0-9-]+")
private val modelId = Regex("[a-z][a-z0-9.-]*")
private val providers = cloudProviders.toSet()
internal val cloudModel = Regex("[A-Za-z0-9._/:-]{1,200}")

private fun Fields.dictation() =
    text("dictation", Limits.MAX_DICTATION_ID_LENGTH).also {
        if (!recordingId.matches(it)) invalid(at("dictation"), "invalid dictation id")
    }

private fun Fields.model(key: String) =
    text(key, Limits.MAX_DICTATION_MODEL_ID_LENGTH).also {
        if (!modelId.matches(it)) invalid(at(key), "invalid model id")
    }

internal fun readSpeechModelId(value: JsonElement, path: String) =
    readText(value, path, Limits.MAX_DICTATION_MODEL_ID_LENGTH).also {
        if (!modelId.matches(it)) invalid(path, "invalid model id")
    }

private fun Fields.allowEmpty(key: String, max: Int) =
    string(key).also {
        if (it.codePointCount(0, it.length) > max) invalid(at(key), "text too long")
    }

internal fun readDownload(f: Fields): DictationDownload =
    when (val state = f.string("state")) {
        "absent",
        "ready" -> DictationDownload(state)
        "downloading" -> DictationDownload(state, f.count("received"), f.count("total"))
        "failed" -> {
            f.text("code", Limits.MAX_DOWNLOAD_CODE_LENGTH)
            DictationDownload(
                state,
                message = f.allowEmpty("message", Limits.MAX_DOWNLOAD_MESSAGE_LENGTH),
            )
        }
        else -> invalid(f.at("state"), "invalid model download")
    }

private fun Fields.decimal(key: String): Double {
    val value = (required(key) as? JsonPrimitive)?.takeIf { !it.isString }?.content
    return value?.toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 }
        ?: invalid(at(key), "expected a number")
}

private fun Fields.speed(key: String) =
    decimal(key).also { if (it == 0.0) invalid(at(key), "expected a speed") }

private fun readMeasures(f: Fields) =
    ModelMeasures(
        f.decimal("wordErrors").also {
            if (it > 100) invalid(f.at("wordErrors"), "expected at most 100")
        },
        f.speed("cpuSpeed"),
        f.speed("gpuSpeed"),
    )

private fun readDictationModel(f: Fields): DictationModel {
    f.text("licence", Limits.MAX_DICTATION_MODEL_TEXT_LENGTH)
    f.boolean("wordList")
    return DictationModel(
        f.model("id"),
        f.text("name", Limits.MAX_DICTATION_MODEL_TEXT_LENGTH),
        f.count("bytes"),
        f.text("languages", Limits.MAX_DICTATION_MODEL_TEXT_LENGTH),
        readDownload(f.fields("download")),
        f.optional("measured") { _, _ -> readMeasures(f.fields("measured")) },
        f.optional("languageCodes") { _, path ->
                f.texts("languageCodes", 256, 3).also {
                    if (!it.all(languageCode::matches)) invalid(path, "invalid language code")
                }
            }
            .orEmpty(),
        f.flag("canTranslateToEnglish", false),
        f.boolean("liveText"),
    )
}

private class CloudDictation(
    val provider: String,
    val offered: List<CloudProvider>,
    val address: String?,
)

private fun readProvider(f: Fields): CloudDictation {
    f.boolean("cloudFallback")
    val address =
        f.orNull("customAddress") { value, path ->
            readText(value, path, MAX_CUSTOM_ADDRESS_LENGTH)
        }
    readDownload(f.fields("voiceDetection"))
    val offered =
        f.list("providers", max = providers.size) { entry ->
            val id = entry.string("id")
            if (id !in providers) invalid(entry.at("id"), "invalid provider")
            val keySet = entry.boolean("keySet")
            val consented = entry.boolean("consented")
            val model =
                entry.orNull("model") { value, path ->
                    readString(value, path).also {
                        if (!cloudModel.matches(it)) invalid(path, "invalid cloud model")
                    }
                }
            val sharing = entry.optional("keySharing", ::readString)
            CloudProvider(id, model, keySet, consented, sharing == "borrowed")
        }
    val provider =
        f.string("provider").also {
            if (it != "local" && it !in providers) invalid(f.at("provider"), "invalid provider")
        }
    return CloudDictation(provider, offered, address)
}

internal fun readEngineFailure(engine: Fields): String? =
    when (engine.string("state")) {
        "failed" -> engine.allowEmpty("message", Limits.MAX_ENGINE_MESSAGE_LENGTH)
        "ready",
        "loading",
        "stopped",
        "starting" -> null
        else -> invalid(engine.at("state"), "invalid engine state")
    }

internal fun readDictationState(f: Fields): DictationState {
    val device = f.string("device")
    if (device !in setOf("auto", "gpu", "cpu")) invalid(f.at("device"), "invalid device")
    f.orNull("using") { value, path ->
        if (readString(value, path) !in setOf("gpu", "cpu")) invalid(path, "invalid device")
    }
    val gpu = f.fields("gpu")
    val gpuState = gpu.string("state")
    when (gpuState) {
        "failed" -> gpu.allowEmpty("message", Limits.MAX_ENGINE_MESSAGE_LENGTH)
        "available",
        "none" -> Unit
        else -> invalid(gpu.at("state"), "invalid GPU state")
    }
    val failure = readEngineFailure(f.fields("engine"))
    val cloud = f.optional("cloud") { _, _ -> readProvider(f.fields("cloud")) }
    return DictationState(
        f.model("model"),
        f.list("models", max = Limits.MAX_DICTATION_MODELS, read = ::readDictationModel),
        f.boolean("dictating"),
        f.optional("cleanUp") { _, _ -> f.boolean("cleanUp") },
        cloud?.provider ?: "local",
        failure,
        cloud?.offered.orEmpty(),
        cloud?.address,
        device != "cpu" && gpuState == "available",
        f.optional("cleanUpInstructions") { _, _ -> f.allowEmpty("cleanUpInstructions", 2000) },
        f.optional("correctionPhrase") { _, _ -> f.allowEmpty("correctionPhrase", 100) },
        device,
        f.fields("engine").string("state"),
        f.flag("engineBusy", false),
        f.nullable("language") { value, path ->
            readString(value, path).also {
                if (!languageCode.matches(it)) invalid(path, "invalid language code")
            }
        },
        f.flag("translateToEnglish", false),
        f.flag("filterSilence", true),
        f.flag("removeFillers", true),
        f.flag("liveText", true),
        if ("unloadAfterMinutes" !in f.json) 15
        else
            f.nullable("unloadAfterMinutes") { value, path ->
                val count = readCount(value, path)
                unloadDelays.find { it.toLong() == count } ?: invalid(path, "invalid unload delay")
            },
    )
}

internal fun readDictationBegin(f: Fields) =
    DictationBegin(f.dictation(), f.model("model"), f.boolean("liveText"))

private fun readCleanUp(f: Fields) =
    DictationCleanUp(
        f.count("revised"),
        f.count("unchanged"),
        f.count("discarded"),
        f.count("skipped"),
        f.orNull("failure") { value, path ->
            readText(value, path, Limits.MAX_DICTATION_END_MESSAGE_LENGTH)
        },
    )

private fun readEnd(f: Fields): DictationEvent.Ended {
    val id = f.dictation()
    val replacement =
        f.optional("replacement") { _, _ -> f.text("replacement", Limits.MAX_PIECE_TEXT_LENGTH) }
    val cleanUp = f.nullable("cleanUp") { _, _ -> readCleanUp(f.fields("cleanUp")) }
    val limit = Limits.MAX_DICTATION_END_MESSAGE_LENGTH
    return when (val reason = f.string("reason")) {
        "finished",
        "cancelled" -> {
            if (f.required("message") != JsonNull) invalid(f.at("message"), "expected null")
            DictationEvent.Ended(id, reason, null, cleanUp, replacement)
        }
        "failed",
        "too_slow",
        "limit" -> DictationEvent.Ended(id, reason, f.text("message", limit), cleanUp, replacement)
        else -> {
            val message = (f.json["message"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val bounded = message?.takeIf { it.codePointCount(0, it.length) in 1..limit }
            DictationEvent.Ended(id, "failed", bounded ?: "Dictation failed.", cleanUp)
        }
    }
}

internal val dictationReaders: Map<String, (Fields) -> DictationEvent> =
    mapOf(
        "dictation.changed" to { DictationEvent.Changed(readDictationState(it)) },
        "dictation.text" to
            {
                DictationEvent.Text(
                    it.dictation(),
                    it.count("piece"),
                    it.text("text", Limits.MAX_PIECE_TEXT_LENGTH),
                )
            },
        "dictation.cleaning" to { DictationEvent.Cleaning(it.dictation()) },
        "dictation.revised" to
            {
                DictationEvent.Revised(
                    it.dictation(),
                    it.count("piece"),
                    it.text("text", Limits.MAX_PIECE_TEXT_LENGTH),
                )
            },
        "dictation.preview" to
            {
                DictationEvent.Preview(
                    it.dictation(),
                    it.count("piece"),
                    it.allowEmpty("committed", Limits.MAX_PIECE_TEXT_LENGTH),
                    it.allowEmpty("tentative", Limits.MAX_PREVIEW_TENTATIVE_LENGTH),
                )
            },
        "dictation.notice" to
            {
                DictationEvent.Notice(
                    it.dictation(),
                    it.text("text", Limits.MAX_DICTATION_END_MESSAGE_LENGTH),
                )
            },
        "dictation.ended" to ::readEnd,
    )

fun readDictationEvent(event: Event) =
    dictationReaders[event.name]?.invoke(Fields(event.data, "data"))

fun unloadDictation() = SessionCall(SessionMethods.dictationUnload, JsonObject(emptyMap()))

fun subscribeDictation() = SessionCall(SessionMethods.dictationSubscribe, JsonObject(emptyMap()))

/** A word from a project's word list, and what speech of it tends to come out as. */
data class DictationTerm(val term: String, val heardAs: List<String>)

/**
 * [engine] is `local` or a cloud provider, and [terms] at most 500 entries of another server's word
 * list; a server without `dictation-engines` ignores both.
 */
fun beginDictation(
    project: String?,
    agent: String?,
    engine: String? = null,
    terms: List<DictationTerm>? = null,
    context: DictationContext? = null,
) =
    SessionCall(
        SessionMethods.dictationBegin,
        buildJsonObject {
            if (engine != null) {
                require(engine == "local" || engine in providers)
                put("engine", engine)
            }
            if (context != null) {
                require(
                    listOf(context.before, context.after).all {
                        it.codePointCount(0, it.length) <= 250
                    }
                )
                put("finalCleanUp", true)
                putJsonObject("context") {
                    put("before", context.before)
                    put("after", context.after)
                }
            }
            if (terms != null) {
                require(terms.size <= 500)
                put(
                    "terms",
                    JsonArray(
                        terms.map { term ->
                            buildJsonObject {
                                put("term", term.term)
                                put("heardAs", JsonArray(term.heardAs.map(::JsonPrimitive)))
                            }
                        }
                    ),
                )
            }
            if (project != null) put("project", entityId(project))
            if (agent != null) {
                require(agent.length <= Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
                put("agent", agent)
            }
        },
    )

private fun checkedId(id: String): String {
    require(id.length <= Limits.MAX_DICTATION_ID_LENGTH && recordingId.matches(id))
    return id
}

private val base64 = Regex("[A-Za-z0-9+/]+={0,2}")

fun dictationAudio(id: String, seq: Long, pcm: String) =
    SessionCall(
        SessionMethods.dictationAudio,
        buildJsonObject {
            require(seq in 0..MAX_SAFE_INTEGER)
            require(
                pcm.length <= Limits.MAX_PCM_LENGTH && pcm.length % 4 == 0 && base64.matches(pcm)
            )
            val bytes = pcm.length / 4 * 3 - pcm.takeLast(2).count { it == '=' }
            require(bytes % 2 == 0 && bytes in 2..Limits.MAX_AUDIO_CHUNK_SAMPLES * 2)
            put("dictation", checkedId(id))
            put("seq", seq)
            put("pcm", pcm)
        },
    )

fun skipDictationCleanUp(id: String) =
    SessionCall(
        SessionMethods.dictationSkipCleanUp,
        buildJsonObject { put("dictation", checkedId(id)) },
    )

fun finishDictation(id: String) =
    SessionCall(SessionMethods.dictationFinish, buildJsonObject { put("dictation", checkedId(id)) })

fun cancelDictation(id: String) =
    SessionCall(SessionMethods.dictationCancel, buildJsonObject { put("dictation", checkedId(id)) })

private fun modelParams(model: String) = buildJsonObject {
    require(model.length <= Limits.MAX_DICTATION_MODEL_ID_LENGTH && modelId.matches(model))
    put("model", model)
}

fun downloadDictation(model: String) =
    SessionCall(SessionMethods.dictationDownload, modelParams(model))

fun cancelDictationDownload(model: String) =
    SessionCall(SessionMethods.dictationCancelDownload, modelParams(model))

fun deleteDictationModel(model: String) =
    SessionCall(SessionMethods.dictationDeleteModel, modelParams(model))

/**
 * What to change: each field left null stays as it is, except [clearsAddress], [automaticLanguage]
 * and [neverUnload].
 */
data class DictationChange(
    val model: String? = null,
    val device: String? = null,
    val cleanUp: Boolean? = null,
    val provider: String? = null,
    val cloudModels: Map<String, String>? = null,
    val customAddress: String? = null,
    val clearsAddress: Boolean = false,
    val cloudFallback: Boolean? = null,
    val language: String? = null,
    val automaticLanguage: Boolean = false,
    val translateToEnglish: Boolean? = null,
    val filterSilence: Boolean? = null,
    val removeFillers: Boolean? = null,
    val liveText: Boolean? = null,
    val unloadAfterMinutes: Int? = null,
    val neverUnload: Boolean = false,
)

fun configureDictation(change: DictationChange) =
    SessionCall(
        SessionMethods.dictationConfigure,
        buildJsonObject {
            change.model?.let {
                require(it.length <= Limits.MAX_DICTATION_MODEL_ID_LENGTH && modelId.matches(it))
                put("model", it)
            }
            change.device?.let {
                require(it in setOf("auto", "gpu", "cpu"))
                put("device", it)
            }
            change.provider?.let {
                require(it == "local" || it in providers)
                put("provider", it)
            }
            change.cloudModels?.let { models ->
                require(models.all { (id, model) -> id in providers && cloudModel.matches(model) })
                put(
                    "cloudModels",
                    buildJsonObject { models.forEach { (id, model) -> put(id, model) } },
                )
            }
            if (change.clearsAddress) put("customAddress", JsonNull)
            else change.customAddress?.let { put("customAddress", it) }
            change.cloudFallback?.let { put("cloudFallback", it) }
            change.cleanUp?.let { put("cleanUp", it) }
            if (change.automaticLanguage) put("language", JsonNull)
            else
                change.language?.let {
                    require(languageCode.matches(it))
                    put("language", it)
                }
            change.translateToEnglish?.let { put("translateToEnglish", it) }
            change.filterSilence?.let { put("filterSilence", it) }
            change.removeFillers?.let { put("removeFillers", it) }
            change.liveText?.let { put("liveText", it) }
            if (change.neverUnload) put("unloadAfterMinutes", JsonNull)
            else
                change.unloadAfterMinutes?.let {
                    require(it in unloadDelays)
                    put("unloadAfterMinutes", it)
                }
        },
    )

fun configureDictation(cleanUp: Boolean) = configureDictation(DictationChange(cleanUp = cleanUp))

internal val keyText = Regex("[!-~]{1,1024}")

/**
 * [key] is 1 to 1,024 printable ASCII characters without spaces. It is sent once and never read
 * back.
 */
fun setDictationKey(provider: String, key: String) =
    SessionCall(
        SessionMethods.dictationSetKey,
        buildJsonObject {
            require(provider in providers && keyText.matches(key))
            put("provider", provider)
            put("key", key)
        },
    )

/** [address] is the custom provider's address the person agreed to send to. */
fun consentDictation(provider: String, given: Boolean, address: String? = null) =
    SessionCall(
        SessionMethods.dictationConsent,
        buildJsonObject {
            require(provider in providers)
            put("provider", provider)
            if (address != null) put("address", address)
            put("given", given)
        },
    )
