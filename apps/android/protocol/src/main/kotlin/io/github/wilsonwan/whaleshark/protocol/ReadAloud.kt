package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The feature of a server that reads aloud. */
const val READ_ALOUD = "read-aloud"

/** The cloud services in the order the protocol lists them. */
val readAloudServices = listOf("xai", "groq", "openrouter", "elevenlabs", "custom")

data class ReadAloudState(
    val model: ReadAloudModel,
    /** In the order to offer them. The first is the default. */
    val voices: List<ReadAloudVoice>,
    val engineFailure: String?,
    /** Null on a server without cloud services. */
    val cloud: ReadAloudCloud?,
)

data class ReadAloudModel(
    val id: String,
    val name: String,
    val bytes: Long,
    val licence: String,
    val download: DictationDownload,
)

/** [language] is in words, such as `American English`. */
data class ReadAloudVoice(val id: String, val name: String, val language: String)

data class ReadAloudCloud(val customAddress: String?, val services: List<ReadAloudService>)

/** How reading aloud and dictation share the key of a company. */
enum class KeySharing {
    /** Dictation's key is used. */
    BORROWED,
    /** Dictation uses this key too. */
    LENT,
    /** Each has its own. */
    SEPARATE,
}

/**
 * [consented] is, for `custom`, consent to the address it has now. [model] and [voice] are what to
 * use until the person chooses, and null where they have to.
 */
data class ReadAloudService(
    val id: String,
    val keySet: Boolean,
    val sharing: KeySharing?,
    val consented: Boolean,
    val hasModels: Boolean,
    val model: String?,
    val voice: String?,
)

/** An entry of a service's list of models or voices. */
data class NamedChoice(val id: String, val name: String, val note: String? = null)

/** A place in the text of a reading, in UTF-16 code units, from [start] up to [end]. */
data class ReadingPiece(val start: Int, val end: Int)

data class StartedReading(val reading: String, val pieces: List<ReadingPiece>)

/**
 * [audio] is base64 of signed 16-bit little-endian mono samples at
 * [ProtocolLimits.READ_ALOUD_SAMPLE_RATE], empty for a piece with nothing to say. The reading ends
 * with the [last] one.
 */
class ReadPiece(val piece: Int, val audio: String, val last: Boolean)

/** Whose voice a reading has. */
sealed interface ReadingVoice {
    data class Model(val voice: String) : ReadingVoice

    /** [voice] is null for a model that takes none, [model] for a service without models. */
    data class Cloud(val service: String, val model: String?, val voice: String?) : ReadingVoice
}

private val readAloudId = Regex("[A-Za-z0-9_.-]{1,${Limits.MAX_READ_ALOUD_ID_LENGTH}}")
private val cloudVoice = Regex("\\P{C}+")
private val audioText = Regex("[A-Za-z0-9+/]*={0,2}")

fun isCloudModel(name: String) = cloudModel.matches(name)

fun isCloudVoice(name: String) =
    cloudVoice.matches(name) && name.length <= Limits.MAX_CLOUD_VOICE_LENGTH

/** Whether [key] is 1 to 1,024 printable ASCII characters without spaces. */
fun isCloudKey(key: String) = keyText.matches(key)

private fun Fields.id(key: String) =
    string(key).also { if (!readAloudId.matches(it)) invalid(at(key), "invalid id") }

private fun Fields.field(key: String) = text(key, Limits.MAX_READ_ALOUD_TEXT_FIELD_LENGTH)

private fun Fields.cloudModelName(key: String) =
    string(key).also { if (!isCloudModel(it)) invalid(at(key), "invalid cloud model") }

private fun Fields.cloudVoiceName(key: String) =
    string(key).also { if (!isCloudVoice(it)) invalid(at(key), "invalid cloud voice") }

private fun readService(f: Fields): ReadAloudService? {
    val id = f.string("id").takeIf { it in readAloudServices } ?: return null
    val sharing = f.optional("keySharing", ::readString)
    return ReadAloudService(
        id,
        f.boolean("keySet"),
        KeySharing.entries.find { it.name.lowercase() == sharing },
        f.boolean("consented"),
        f.boolean("hasModels"),
        f.orNull("model") { _, _ -> f.cloudModelName("model") },
        f.orNull("voice") { _, _ -> f.cloudVoiceName("voice") },
    )
}

private fun readCloud(f: Fields) =
    ReadAloudCloud(
        f.orNull("customAddress") { value, path ->
            readText(value, path, MAX_CUSTOM_ADDRESS_LENGTH)
        },
        f.list("services", max = MAX_SERVICES, read = ::readService).filterNotNull(),
    )

internal fun readReadAloudState(f: Fields): ReadAloudState {
    val model = f.fields("model")
    return ReadAloudState(
        ReadAloudModel(
            model.id("id"),
            model.field("name"),
            model.count("bytes"),
            model.field("licence"),
            readDownload(model.fields("download")),
        ),
        f.list("voices", max = Limits.MAX_READ_ALOUD_VOICES) {
            ReadAloudVoice(it.id("id"), it.field("name"), it.field("language"))
        },
        readEngineFailure(f.fields("engine")),
        f.optional("cloud") { _, _ -> readCloud(f.fields("cloud")) },
    )
}

internal fun readStartedReading(f: Fields) =
    StartedReading(
        f.id("reading"),
        f.list("pieces", 1, Limits.MAX_READ_ALOUD_PIECES) {
            val start = it.count("start")
            val end = it.count("end")
            if (start >= end || end > Limits.MAX_READ_ALOUD_TEXT_LENGTH)
                invalid(it.at("end"), "invalid piece")
            ReadingPiece(start.toInt(), end.toInt())
        },
    )

internal fun readReadPiece(f: Fields): ReadPiece {
    val piece = f.count("piece")
    if (piece >= Limits.MAX_READ_ALOUD_PIECES) invalid(f.at("piece"), "invalid piece")
    val audio = f.string("audio")
    if (
        audio.length > Limits.MAX_READ_ALOUD_AUDIO_LENGTH ||
            audio.length % 4 != 0 ||
            !audioText.matches(audio)
    )
        invalid(f.at("audio"), "invalid audio")
    return ReadPiece(piece.toInt(), audio, f.boolean("last"))
}

internal fun readCloudModels(f: Fields) =
    f.list("models", max = Limits.MAX_CLOUD_VOICES) {
        NamedChoice(it.cloudModelName("id"), it.field("name"))
    }

internal fun readCloudVoices(f: Fields) =
    f.list("voices", max = Limits.MAX_CLOUD_VOICES) {
        NamedChoice(
            it.cloudVoiceName("id"),
            it.field("name"),
            it.optional("note") { _, _ -> it.field("note") },
        )
    }

data class ReadAloudChanged(val state: ReadAloudState) : KnownEvent

private const val CHANGED = "readAloud.changed"

internal val readAloudReaders: Map<String, (Fields) -> ReadAloudChanged> =
    mapOf(CHANGED to { ReadAloudChanged(readReadAloudState(it)) })

fun readReadAloudEvent(event: Event) =
    readAloudReaders[event.name]?.invoke(Fields(event.data, "data"))

private const val MAX_SERVICES = 16
private val nothing = JsonObject(emptyMap())

private fun service(id: String): JsonObject {
    require(id in readAloudServices)
    return buildJsonObject { put("service", id) }
}

private fun textOrNull(value: String?) = value?.let(::JsonPrimitive) ?: JsonNull

fun subscribeReadAloud() = SessionCall(SessionMethods.readAloudSubscribe, nothing)

fun downloadReadAloud() = SessionCall(SessionMethods.readAloudDownload, nothing)

fun cancelReadAloudDownload() = SessionCall(SessionMethods.readAloudCancelDownload, nothing)

fun deleteReadAloudModel() = SessionCall(SessionMethods.readAloudDeleteModel, nothing)

/** [address] is where the custom service is, or null for nowhere. */
fun configureReadAloud(address: String?) =
    SessionCall(
        SessionMethods.readAloudConfigure,
        buildJsonObject { put("customAddress", textOrNull(address)) },
    )

/** [key] must pass [isCloudKey]. It is sent once and never read back. */
fun setReadAloudKey(service: String, key: String): SessionCall<Unit> {
    require(isCloudKey(key))
    return SessionCall(
        SessionMethods.readAloudSetKey,
        JsonObject(service(service) + ("key" to JsonPrimitive(key))),
    )
}

fun removeReadAloudKey(service: String) =
    SessionCall(SessionMethods.readAloudRemoveKey, service(service))

/** [address] is the custom service's address the person agreed to send to. */
fun consentReadAloud(service: String, given: Boolean, address: String? = null) =
    SessionCall(
        SessionMethods.readAloudConsent,
        JsonObject(
            service(service) +
                listOfNotNull(
                    address?.let { "address" to JsonPrimitive(it) },
                    "given" to JsonPrimitive(given),
                )
        ),
    )

fun readAloudCloudModels(service: String) =
    SessionCall(SessionMethods.readAloudCloudModels, service(service))

fun readAloudCloudVoices(service: String, model: String?): SessionCall<List<NamedChoice>> {
    require(model == null || isCloudModel(model))
    return SessionCall(
        SessionMethods.readAloudCloudVoices,
        JsonObject(service(service) + ("model" to textOrNull(model))),
    )
}

/**
 * [text] is plain sentences of at most [ProtocolLimits.MAX_READ_ALOUD_TEXT_LENGTH] UTF-16 code
 * units. A line break in it ends a piece. The voice speaks at its own speed, which the phone
 * changes as it plays.
 */
fun startReading(text: String, voice: ReadingVoice): SessionCall<StartedReading> {
    require(text.isNotBlank() && text.length <= Limits.MAX_READ_ALOUD_TEXT_LENGTH)
    return SessionCall(
        SessionMethods.readAloudStart,
        buildJsonObject {
            put("text", text)
            when (voice) {
                is ReadingVoice.Model -> {
                    require(readAloudId.matches(voice.voice))
                    put("voice", voice.voice)
                }
                is ReadingVoice.Cloud -> {
                    require(voice.model == null || isCloudModel(voice.model))
                    require(voice.voice == null || isCloudVoice(voice.voice))
                    put(
                        "cloud",
                        JsonObject(
                            service(voice.service) +
                                mapOf(
                                    "model" to textOrNull(voice.model),
                                    "voice" to textOrNull(voice.voice),
                                )
                        ),
                    )
                }
            }
            put("speed", 1)
        },
    )
}

private fun reading(id: String): JsonObject {
    require(readAloudId.matches(id))
    return buildJsonObject { put("reading", id) }
}

fun nextPiece(reading: String) = SessionCall(SessionMethods.readAloudNext, reading(reading))

fun stopReading(reading: String) = SessionCall(SessionMethods.readAloudStop, reading(reading))
