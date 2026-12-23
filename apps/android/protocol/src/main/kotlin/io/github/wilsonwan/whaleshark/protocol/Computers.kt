package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** An SSH host key as a `known_hosts` file has it: its type and the key in base64. */
data class ListedKey(val type: String, val encoded: String) {
    internal fun json() = buildJsonObject {
        put("type", type)
        put("encoded", encoded)
    }

    internal companion object {
        private val types = Regex("[a-z0-9@.-]{1,64}")
        private val base64 = Regex("[A-Za-z0-9+/]{1,1366}={0,2}")

        fun read(data: Fields) =
            ListedKey(
                data.matching("type", types),
                data.matching("encoded", base64, MAX_ENCODED_LENGTH),
            )
    }
}

data class ListedAddress(val address: String, val port: Int) {
    companion object {
        fun isHost(text: String) = hosts.matches(text)
    }
}

private val users = Regex("[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,63}")
private val hosts = Regex("[A-Za-z0-9._:][A-Za-z0-9._:-]{0,252}")

internal fun Fields.user(key: String) = matching(key, users)

internal fun Fields.addresses(key: String) =
    list(key, max = MAX_LISTED_ADDRESSES) {
        ListedAddress(it.matching("address", hosts), it.port("port"))
    }

/**
 * What a computer says about itself, so that a device that never saw it can connect to it. It holds
 * no secret.
 */
data class ListedComputer(
    /** The server's id for life. */
    val id: String,
    val name: String,
    val icon: String? = null,
    val user: String,
    /** Where its SSH server answers, best first. Empty while [closed] says why. */
    val addresses: List<ListedAddress>,
    /** A claim, until this device has another reason to trust them. */
    val hostKeys: List<ListedKey>,
    /** Why no other device can reach it, and what to do about it, in one line for a person. */
    val closed: String? = null,
) {
    val canConnect
        get() = closed == null && addresses.isNotEmpty()

    fun json() = buildJsonObject {
        put("id", id)
        put("name", name)
        icon?.let { put("icon", it) }
        put("user", user)
        putJsonArray("addresses") {
            for (one in addresses) addJsonObject {
                put("address", one.address)
                put("port", one.port)
            }
        }
        put("hostKeys", JsonArray(hostKeys.map(ListedKey::json)))
        closed?.let { put("closed", it) }
    }

    companion object {
        fun isUser(text: String) = users.matches(text)

        internal fun read(data: Fields) =
            ListedComputer(
                data.matching("id", serverId),
                data.plainName("name", MAX_COMPUTER_NAME_LENGTH),
                data.optional("icon", ::readString)?.also {
                    if (it.length > MAX_ICON_LENGTH) invalid(data.at("icon"), "too long")
                },
                data.user("user"),
                data.addresses("addresses"),
                data.list("hostKeys", max = MAX_LISTED_KEYS, read = ListedKey::read),
                if ("closed" in data.json) data.plainName("closed", MAX_CLOSED_LENGTH) else null,
            )

        /** Null for anything that is no computer of the list. */
        fun readOrNull(json: JsonElement?): ListedComputer? =
            try {
                (json as? JsonObject)?.let { read(Fields(it, "")) }
            } catch (_: JsonReadException) {
                null
            }
    }
}

private const val MAX_COMPUTER_NAME_LENGTH = 255
private const val MAX_ENCODED_LENGTH = 1368
private const val MAX_ICON_LENGTH = 32
private const val MAX_CLOSED_LENGTH = 300
private const val MAX_LISTED_ADDRESSES = 8
internal const val MAX_LISTED_KEYS = 8

internal fun Fields.port(key: String): Int {
    val port = count(key)
    if (port !in 1..65535) invalid(at(key), "expected a port")
    return port.toInt()
}

/** `Default_Ignorable_Code_Point` of Unicode 17, which Java's patterns have no name for. */
private const val IGNORABLE =
    "\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b-\\u200f" +
        "\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0\\ufff0-\\ufff8" +
        "\\x{1bca0}-\\x{1bca3}\\x{1d173}-\\x{1d17a}\\x{e0000}-\\x{e0fff}"

private val invisible = Regex("[\\p{C}\\p{Zl}\\p{Zp}$IGNORABLE]")

/** Blanks at the edges as JavaScript's `trim` sees them. */
private val blankEdge = Regex("^[\\s\\p{Z}]|[\\s\\p{Z}]$")

private fun isPlainName(text: String, max: Int) =
    text.codePointCount(0, text.length) in 1..max &&
        !invisible.containsMatchIn(text) &&
        !blankEdge.containsMatchIn(text)

/** One short line that shows as it is: no control or invisible character, and no blank edge. */
internal fun Fields.plainName(key: String, max: Int) =
    string(key).also { if (!isPlainName(it, max)) invalid(at(key), "expected visible text") }

/** [text] as a name of at most [max] characters that every device shows, or null. */
internal fun plainNameOf(text: String, max: Int): String? {
    val visible = text.replace(invisible, " ").trim()
    val length = minOf(max, visible.codePointCount(0, visible.length))
    val cut = visible.substring(0, visible.offsetByCodePoints(0, length))
    return cut.trim().takeIf { isPlainName(it, max) }
}

/** What a server that announces [FEATURE] tells about the computers of the person. */
object Computers {
    /** It also stands for the methods of [Access] and for [Phones.letIn]. */
    const val FEATURE = "other-computers"
    const val CHANGED = "computers.changed"
    const val HIDDEN = "computers.hidden"
    private const val PREFIX = "computer."

    /** The saved setting that holds a computer of the list, or null once it was forgotten. */
    fun settingName(id: String) = PREFIX + id

    /** The id of the computer a saved setting is about, or null when it is another setting. */
    fun ofSetting(name: String): String? =
        name.takeIf { it.startsWith(PREFIX) }?.removePrefix(PREFIX)?.takeIf(serverId::matches)

    /** [computer] is null while the server cannot tell. */
    class Description(val computer: ListedComputer?)

    private fun readDescription(data: Fields) =
        Description(
            if (data.required("computer") is JsonNull) null
            else ListedComputer.read(data.fields("computer"))
        )

    /** Describes the server's computer, and starts [CHANGED] for each later change. */
    fun subscribe() =
        SessionCall(
            SessionMethod("computers.subscribe", ::readDescription),
            JsonObject(emptyMap()),
        )

    /** The description in a [CHANGED] event, or null when it cannot be read. */
    fun changed(event: Event): Description? =
        try {
            readDescription(Fields(event.data, ""))
        } catch (_: JsonReadException) {
            null
        }

    private val reached = SessionMethod("computers.reached") { Unit }

    /**
     * Tells where this device reached the computer over SSH, with the host keys it was shown there.
     */
    fun reached(host: String, port: Int, keys: List<ListedKey>) =
        SessionCall(
            reached,
            buildJsonObject {
                put("host", host)
                put("port", port)
                put("keys", JsonArray(keys.map(ListedKey::json)))
            },
        )

    /** The ids in the value of [HIDDEN]. */
    fun readHidden(value: JsonElement?): List<String> =
        (value as? JsonArray).orEmpty().mapNotNull { id ->
            (id as? JsonPrimitive)?.contentOrNull?.takeIf(serverId::matches)
        }
}
