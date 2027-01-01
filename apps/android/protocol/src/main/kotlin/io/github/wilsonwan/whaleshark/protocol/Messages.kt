package io.github.wilsonwan.whaleshark.protocol

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

sealed interface Message

data class AppInfo(val name: String, val version: String)

/** [protocol] is the major version. Feature names and app texts are counted in code points. */
/** [now] is what the clock of a server said when it sent this. Null from older servers. */
data class Hello(
    val protocol: Long,
    val features: List<String>,
    val app: AppInfo,
    val now: Long? = null,
) : Message

/**
 * [params] is empty when the request has none. A received request's [params] may be any JSON value,
 * as the package reads it; a request this client sends carries an object. They can hold keys and
 * codes, so the text form leaves them out. A received [trace] that cannot be read is null.
 */
data class Request(
    val id: Long,
    val method: String,
    val params: JsonElement,
    val trace: Trace? = null,
) : Message {
    internal val secret: Boolean
        get() =
            method == "sessions.sendWithSecrets" ||
                method == "projects.setSecret" ||
                method == "agents.setSecret" ||
                method == "agents.acp" &&
                    ((params as? JsonObject)?.get("env") as? JsonObject)?.isNotEmpty() == true ||
                method == "sessions.answer" &&
                    ((params as? JsonObject)?.get("answer") as? JsonObject)?.get("kind") ==
                        JsonPrimitive("secret")

    override fun toString() = "Request(id=$id, method=$method)"
}

/** The text form of a reply leaves out what it holds, as that of a [Request] does. */
sealed interface Reply : Message {
    val id: Long

    data class Success(override val id: Long, val result: JsonObject) : Reply {
        override fun toString() = "Reply.Success(id=$id)"
    }

    data class Failure(override val id: Long, val error: ReplyError) : Reply {
        override fun toString() = "Reply.Failure(id=$id)"
    }
}

/** [code] is an open set: [ErrorCodes] holds the known ones. */
data class ReplyError(val code: String, val message: String)

data class Event(val name: String, val data: JsonObject) : Message

/** [reason] is an open set: [ByeReasons] holds the known ones. */
data class Bye(val reason: String, val message: String) : Message

object ErrorCodes {
    const val UNKNOWN_METHOD = "unknown_method"
    const val INVALID_PARAMS = "invalid_params"
    const val INTERNAL = "internal"
    const val TOO_LARGE = "too_large"
    const val NOT_FOUND = "not_found"
    const val NOT_A_FOLDER = "not_a_folder"
    const val PERMISSION_DENIED = "permission_denied"
    const val NOT_ALLOWED = "not_allowed"
    const val ALREADY_ADDED = "already_added"
    const val ALREADY_EXISTS = "already_exists"
    const val CONFLICT = "conflict"
    const val TOO_MANY_CLONES = "too_many_clones"
    const val TOO_MANY_PROJECTS = "too_many_projects"
    const val TIMED_OUT = "timed_out"
    const val UNKNOWN_AGENT = "unknown_agent"
    const val AGENT_UNAVAILABLE = "agent_unavailable"
    const val SESSION_BUSY = "session_busy"
    const val REQUEST_CLOSED = "request_closed"
    const val PAGE_REMOVED = "page_removed"
    const val MODE_UNAVAILABLE = "mode_unavailable"
    const val TOO_MANY_SESSIONS = "too_many_sessions"
    const val TOO_MANY_SUBSCRIPTIONS = "too_many_subscriptions"
    const val GIT_UNAVAILABLE = "git_unavailable"
    const val LIMIT_REACHED = "limit_reached"
    const val WORKTREE_MISSING = "worktree_missing"
    const val WORKTREE_REMOVED = "worktree_removed"
    const val FETCH_FAILED = "fetch_failed"
    const val NOT_A_REPOSITORY = "not_a_repository"
    const val GIT_BUSY = "git_busy"
    const val GIT_FAILED = "git_failed"
    const val OPERATION_IN_PROGRESS = "operation_in_progress"
    const val NO_BRANCH = "no_branch"
    const val NOTHING_TO_COMMIT = "nothing_to_commit"
    const val NO_UPSTREAM = "no_upstream"
    const val NO_REMOTE = "no_remote"
    const val HOOK_FAILED = "hook_failed"
    const val SIGNING_FAILED = "signing_failed"
    const val DIVERGED = "diverged"
    const val REJECTED = "rejected"
    const val AUTHENTICATION_FAILED = "authentication_failed"
    const val DOWNLOAD_BUSY = "download_busy"
    const val NO_SPACE = "no_space"
    const val CHECKSUM_MISMATCH = "checksum_mismatch"
    const val DOWNLOAD_FAILED = "download_failed"
    const val DICTATION_BUSY = "dictation_busy"
    const val ENGINE_FAILED = "engine_failed"
    const val ENGINE_TIMEOUT = "engine_timeout"
    const val MODEL_MISSING = "model_missing"
    const val AUDIO_OUT_OF_ORDER = "audio_out_of_order"
    const val NOT_A_FILE = "not_a_file"
    const val OUTSIDE_FOLDER = "outside_folder"
    const val FILES_BUSY = "files_busy"
    const val QUEUE_FULL = "queue_full"
    const val UNSUPPORTED = "unsupported"
    const val ALREADY_SENT = "already_sent"
    const val TERMINALS_UNAVAILABLE = "terminals_unavailable"
    const val TOO_MANY_TERMINALS = "too_many_terminals"
    const val TOO_MANY_ATTACHMENTS = "too_many_attachments"
    const val TERMINAL_BUSY = "terminal_busy"
    const val TOO_MANY_UPLOADS = "too_many_uploads"
    const val STORAGE_FULL = "storage_full"
    const val TERMINAL_EXITED = "terminal_exited"
    const val PROJECT_PAUSED = "project_paused"
}

object ByeReasons {
    const val INCOMPATIBLE = "incompatible"
    const val PROTOCOL_ERROR = "protocol_error"
    const val HELLO_TIMEOUT = "hello_timeout"
    const val BUSY = "busy"
    const val STOPPING = "stopping"
}

sealed interface ParsedMessage {
    data class Known(val message: Message) : ParsedMessage

    /** It is ignored. */
    data class UnknownType(val type: String) : ParsedMessage

    /** The body breaks the rules: the reader sends `bye` with `protocol_error`. */
    data class Invalid(val problem: String) : ParsedMessage
}

private val messageReaders: Map<String, (Fields) -> Message> =
    mapOf(
        "hello" to ::readHello,
        "request" to ::readRequest,
        "reply" to ::readReply,
        "event" to ::readEvent,
        "bye" to ::readBye,
    )

/**
 * Reads the body of a message frame: strict UTF-8 holding one JSON object with a string `type`,
 * checked against the fields of its type. Unknown fields are dropped. A problem names the path of
 * the field that failed, never the content of the message.
 */
fun parseMessage(body: ByteArray): ParsedMessage {
    val text =
        try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(body))
                .toString()
        } catch (_: CharacterCodingException) {
            return ParsedMessage.Invalid("a message is not valid UTF-8")
        }
    jsonTextProblem(text)?.let {
        return ParsedMessage.Invalid(it)
    }
    val value =
        try {
            Json.parseToJsonElement(text)
        } catch (_: SerializationException) {
            return ParsedMessage.Invalid("a message is not valid JSON")
        }
    if (value !is JsonObject) return ParsedMessage.Invalid("a message is not a JSON object")
    val type =
        (value["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ParsedMessage.Invalid("a message has no string type")
    val reader = messageReaders[type] ?: return ParsedMessage.UnknownType(type)
    return try {
        ParsedMessage.Known(reader(Fields(value, "")))
    } catch (e: JsonReadException) {
        ParsedMessage.Invalid("a $type message is invalid: ${e.message}")
    }
}

private fun readHello(fields: Fields): Hello {
    val protocol = readInteger(fields.required("protocol"), fields.at("protocol"))
    val features = fields.array("features")
    val featuresPath = fields.at("features")
    if (features.size > ProtocolLimits.MAX_FEATURES) {
        invalid(featuresPath, "expected at most ${ProtocolLimits.MAX_FEATURES} entries")
    }
    val names = features.mapIndexed { index, feature ->
        readText(feature, "$featuresPath[$index]", ProtocolLimits.MAX_FEATURE_NAME_LENGTH)
    }
    val app = fields.fields("app")
    return Hello(
        protocol,
        names,
        AppInfo(
            app.text("name", ProtocolLimits.MAX_APP_TEXT_LENGTH),
            app.text("version", ProtocolLimits.MAX_APP_TEXT_LENGTH),
        ),
        fields.optional("now", ::readCount),
    )
}

private fun readRequest(fields: Fields) =
    Request(
        id = fields.count("id"),
        method = fields.string("method"),
        params = fields.json["params"] ?: JsonObject(emptyMap()),
        trace =
            (fields.json["trace"] as? JsonPrimitive)
                ?.takeIf { it.isString }
                ?.let { Trace.read(it.content) },
    )

private fun readReply(fields: Fields): Reply {
    val id = fields.count("id")
    val result = fields.optional("result", ::readObject)
    val error =
        fields.optional("error") { value, path ->
            val error = Fields(readObject(value, path), path)
            ReplyError(error.string("code"), error.string("message"))
        }
    return when {
        result != null && error == null -> Reply.Success(id, result)
        error != null && result == null -> Reply.Failure(id, error)
        else -> invalid("", "expected exactly one of result and error")
    }
}

private fun readEvent(fields: Fields) = Event(fields.string("name"), fields.obj("data"))

private fun readBye(fields: Fields) = Bye(fields.string("reason"), fields.string("message"))

private fun Event.json() = buildJsonObject {
    put("type", "event")
    put("name", name)
    put("data", data)
}

internal fun JsonObject.compactBytes() = escapeLoneSurrogates(toString()).encodeToByteArray()

/** Size of the compact event JSON in UTF-8, excluding the frame header and kind byte. */
val Event.encodedBytes: Int
    get() = json().compactBytes().size

fun encodeMessage(message: Message): ByteArray {
    val json =
        when (message) {
            is Hello ->
                buildJsonObject {
                    put("type", "hello")
                    put("protocol", message.protocol)
                    put("features", JsonArray(message.features.map(::JsonPrimitive)))
                    put(
                        "app",
                        buildJsonObject {
                            put("name", message.app.name)
                            put("version", message.app.version)
                        },
                    )
                    message.now?.let { put("now", it) }
                }
            is Request ->
                buildJsonObject {
                    put("type", "request")
                    put("id", message.id)
                    put("method", message.method)
                    put("params", message.params)
                    message.trace?.let { put("trace", it.toString()) }
                }
            is Reply.Success ->
                buildJsonObject {
                    put("type", "reply")
                    put("id", message.id)
                    put("result", message.result)
                }
            is Reply.Failure ->
                buildJsonObject {
                    put("type", "reply")
                    put("id", message.id)
                    put(
                        "error",
                        buildJsonObject {
                            put("code", message.error.code)
                            put("message", message.error.message)
                        },
                    )
                }
            is Event -> message.json()
            is Bye ->
                buildJsonObject {
                    put("type", "bye")
                    put("reason", message.reason)
                    put("message", message.message)
                }
        }
    return encodeFrame(MESSAGE_KIND, json.compactBytes())
}

/**
 * A lone surrogate has no UTF-8 form. JSON text holds one only inside a string, where `\uXXXX`
 * writes it as JavaScript's `JSON.stringify` does.
 */
private fun escapeLoneSurrogates(json: String): String {
    if (json.indices.none { isLoneSurrogate(json, it) }) return json
    return buildString {
        json.forEachIndexed { i, char ->
            if (isLoneSurrogate(json, i))
                append("\\u").append(char.code.toString(16).padStart(4, '0'))
            else append(char)
        }
    }
}

private fun isLoneSurrogate(text: String, i: Int): Boolean {
    val char = text[i]
    return when {
        char.isHighSurrogate() -> i + 1 >= text.length || !text[i + 1].isLowSurrogate()
        char.isLowSurrogate() -> i == 0 || !text[i - 1].isHighSurrogate()
        else -> false
    }
}
