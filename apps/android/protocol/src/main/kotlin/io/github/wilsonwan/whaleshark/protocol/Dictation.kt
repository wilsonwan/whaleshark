package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class DictationState(
    val model: String,
    val models: List<DictationModel>,
    val dictating: Boolean,
    val cleanUp: Boolean?,
    val provider: String,
    val engineFailure: String?,
)

data class DictationModel(
    val id: String,
    val name: String,
    val bytes: Long,
    val download: DictationDownload,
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
    ) : Recording
}

private val recordingId = Regex("[A-Za-z0-9-]+")
private val modelId = Regex("[a-z][a-z0-9.-]*")
private val providers = setOf("openai", "xai", "groq", "openrouter", "custom")
private val cloudModel = Regex("[A-Za-z0-9._/:-]{1,200}")

private fun Fields.dictation() =
    text("dictation", Limits.MAX_DICTATION_ID_LENGTH).also {
        if (!recordingId.matches(it)) invalid(at("dictation"), "invalid dictation id")
    }

private fun Fields.model(key: String) =
    text(key, Limits.MAX_DICTATION_MODEL_ID_LENGTH).also {
        if (!modelId.matches(it)) invalid(at(key), "invalid model id")
    }

private fun Fields.allowEmpty(key: String, max: Int) =
    string(key).also {
        if (it.codePointCount(0, it.length) > max) invalid(at(key), "text too long")
    }

private fun readDownload(f: Fields): DictationDownload =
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

private fun readDictationModel(f: Fields): DictationModel {
    f.text("licence", Limits.MAX_DICTATION_MODEL_TEXT_LENGTH)
    f.text("languages", Limits.MAX_DICTATION_MODEL_TEXT_LENGTH)
    f.boolean("wordList")
    f.boolean("liveText")
    return DictationModel(
        f.model("id"),
        f.text("name", Limits.MAX_DICTATION_MODEL_TEXT_LENGTH),
        f.count("bytes"),
        readDownload(f.fields("download")),
    )
}

private fun readProvider(f: Fields): String {
    f.boolean("cloudFallback")
    f.orNull("customAddress") { value, path -> readText(value, path, 2048) }
    readDownload(f.fields("voiceDetection"))
    f.list("providers", max = providers.size) { entry ->
        if (entry.string("id") !in providers) invalid(entry.at("id"), "invalid provider")
        entry.boolean("keySet")
        entry.boolean("consented")
        entry.orNull("model") { value, path ->
            if (!cloudModel.matches(readString(value, path))) invalid(path, "invalid cloud model")
        }
    }
    return f.string("provider").also {
        if (it != "local" && it !in providers) invalid(f.at("provider"), "invalid provider")
    }
}

internal fun readDictationState(f: Fields): DictationState {
    if (f.string("device") !in setOf("auto", "gpu", "cpu"))
        invalid(f.at("device"), "invalid device")
    f.orNull("using") { value, path ->
        if (readString(value, path) !in setOf("gpu", "cpu")) invalid(path, "invalid device")
    }
    val gpu = f.fields("gpu")
    when (gpu.string("state")) {
        "failed" -> gpu.allowEmpty("message", Limits.MAX_ENGINE_MESSAGE_LENGTH)
        "available",
        "none" -> Unit
        else -> invalid(gpu.at("state"), "invalid GPU state")
    }
    val engine = f.fields("engine")
    val failure =
        when (engine.string("state")) {
            "failed" -> engine.allowEmpty("message", Limits.MAX_ENGINE_MESSAGE_LENGTH)
            "ready",
            "loading",
            "stopped",
            "starting" -> null
            else -> invalid(engine.at("state"), "invalid engine state")
        }
    return DictationState(
        f.model("model"),
        f.list("models", max = Limits.MAX_DICTATION_MODELS, read = ::readDictationModel),
        f.boolean("dictating"),
        f.optional("cleanUp") { _, _ -> f.boolean("cleanUp") },
        f.optional("cloud") { _, _ -> readProvider(f.fields("cloud")) } ?: "local",
        failure,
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
    val cleanUp = f.nullable("cleanUp") { _, _ -> readCleanUp(f.fields("cleanUp")) }
    val limit = Limits.MAX_DICTATION_END_MESSAGE_LENGTH
    return when (val reason = f.string("reason")) {
        "finished",
        "cancelled" -> {
            if (f.required("message") != JsonNull) invalid(f.at("message"), "expected null")
            DictationEvent.Ended(id, reason, null, cleanUp)
        }
        "failed",
        "too_slow",
        "limit" -> DictationEvent.Ended(id, reason, f.text("message", limit), cleanUp)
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

fun subscribeDictation() = SessionCall(SessionMethods.dictationSubscribe, JsonObject(emptyMap()))

fun beginDictation(project: String?, agent: String?) =
    SessionCall(
        SessionMethods.dictationBegin,
        buildJsonObject {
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
