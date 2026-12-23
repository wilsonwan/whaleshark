package io.github.wilsonwan.whaleshark.protocol

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import kotlin.time.Duration.Companion.minutes
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

private const val MAX_DEVICE_NAME_LENGTH = 64
private const val MAX_REASON_LENGTH = 32
private const val NUMBERS = 1_000_000L
private const val RANDOM_BYTES = 32

private val bytes32 = Regex("[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=")
private val requestPattern = Regex("[0-9a-f]{32}")

/** What the asking device committed to, and shows once it has the other side's value. */
data class AccessOpening(
    val random: String,
    /** Base64 of its Ed25519 public key. */
    val key: String,
    val name: String,
    val computers: List<Asked>,
) {
    data class Asked(val id: String, val hostKeys: List<ListedKey>)

    private fun text() = buildString {
        append("random $random\nkey $key\nname $name\n")
        for ((id, hostKeys) in computers) {
            append("computer $id\n")
            for (one in hostKeys) append("host ${one.type} ${one.encoded}\n")
        }
    }

    fun commitment(): String = base64(sha256("whaleshark-access 1\n${text()}"))

    /** The six digits both devices show, for the other side's [value]. */
    fun number(value: String): String {
        val digest = sha256("whaleshark-access-number 1\nvalue $value\n${text()}")
        val first = ByteBuffer.wrap(digest).int.toLong() and 0xFFFF_FFFFL
        return (first % NUMBERS).toString().padStart(6, '0')
    }

    internal fun json() = buildJsonObject {
        put("random", random)
        put("key", key)
        put("name", name)
        putJsonArray("computers") {
            for ((id, hostKeys) in computers) addJsonObject {
                put("id", id)
                put("hostKeys", JsonArray(hostKeys.map(ListedKey::json)))
            }
        }
    }

    companion object {
        internal fun read(data: Fields) =
            AccessOpening(
                data.matching("random", bytes32),
                data.matching("key", bytes32),
                data.plainName("name", MAX_DEVICE_NAME_LENGTH),
                data.list("computers", 1, Access.MAX_COMPUTERS) {
                    Asked(
                        it.matching("id", serverId),
                        it.list("hostKeys", 1, MAX_LISTED_KEYS, ListedKey::read),
                    )
                },
            )

        /** What this device calls itself on the other one. */
        fun deviceName(name: String) = plainNameOf(name, MAX_DEVICE_NAME_LENGTH) ?: "Phone"
    }
}

private fun base64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

private fun sha256(text: String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray())

/** A request of another device, as a server carries it. */
data class AccessRequest(
    val request: String,
    val commitment: String,
    val computers: List<String>,
    /** Null until the asking device took a value and showed what it had committed to. */
    val opened: Opened? = null,
) {
    data class Opened(val value: String, val opening: AccessOpening)
}

data class AccessOutcome(
    /** Null when nobody answered in time. */
    val letIn: Boolean?,
    /** The computers that now let the device in. */
    val done: List<String> = emptyList(),
    val problems: List<Problem> = emptyList(),
) {
    /** [reason] is an open word. */
    data class Problem(val id: String, val reason: String)

    companion object {
        const val OTHER_KEY = "other-key"
        const val FAILED = "failed"
        const val NOT_CONNECTED = "not-connected"
    }
}

/**
 * How a device without access to some computers asks for it. A server only carries these, and lets
 * nobody in. A server answers them when it announces [Computers.FEATURE].
 */
object Access {
    const val CHANGED = "access.changed"
    const val OFFERED = "access.offered"
    const val ENDED = "access.ended"

    /** How long a request lives. */
    val lifetime = 5.minutes

    /** The most computers one request asks for. */
    const val MAX_COMPUTERS = 32

    private val random = SecureRandom.getInstanceStrong()

    /** Base64 of 32 fresh random bytes. */
    fun random(): String = base64(ByteArray(RANDOM_BYTES).also(random::nextBytes))

    fun key(publicKey: ByteArray): String {
        require(publicKey.size == RANDOM_BYTES)
        return base64(publicKey)
    }

    private fun ids(ids: List<String>) = JsonArray(ids.map(::JsonPrimitive))

    private fun Fields.ids(key: String, min: Int = 0) =
        array(key)
            .also {
                if (it.size !in min..MAX_COMPUTERS) invalid(at(key), "unexpected number of entries")
            }
            .mapIndexed { index, id ->
                readString(id, "${at(key)}[$index]").also {
                    if (!serverId.matches(it)) invalid(at(key), "expected ids")
                }
            }

    private fun readWaiting(data: Fields) =
        data.list("requests") { one ->
            AccessRequest(
                one.matching("request", requestPattern),
                one.matching("commitment", bytes32),
                one.ids("computers", 1),
                if ("opened" !in one.json) null
                else
                    one.fields("opened").let {
                        AccessRequest.Opened(
                            it.matching("value", bytes32),
                            AccessOpening.read(it.fields("opening")),
                        )
                    },
            )
        }

    private val ask = SessionMethod("access.ask") { it.matching("request", requestPattern) }

    /** Asks the devices connected to this server, and gives the id of the request. */
    fun ask(commitment: String, computers: List<String>) =
        SessionCall(
            ask,
            buildJsonObject {
                put("commitment", commitment)
                put("computers", ids(computers))
            },
        )

    private val open = SessionMethod("access.open") { Unit }

    fun open(request: String, value: String, opening: AccessOpening) =
        SessionCall(
            open,
            buildJsonObject {
                put("request", request)
                put("value", value)
                put("opening", opening.json())
            },
        )

    private val cancel = SessionMethod("access.cancel") { Unit }

    fun cancel(request: String) = SessionCall(cancel, buildJsonObject { put("request", request) })

    private val subscribe = SessionMethod("access.subscribe", ::readWaiting)

    /** Gives the requests of other devices, and starts [CHANGED] for each later list. */
    fun subscribe() = SessionCall(subscribe, JsonObject(emptyMap()))

    private val offer = SessionMethod("access.offer") { Unit }

    fun offer(request: String, value: String) =
        SessionCall(
            offer,
            buildJsonObject {
                put("request", request)
                put("value", value)
            },
        )

    private val agree = SessionMethod("access.agree") { it.matching("value", bytes32) }

    /** Gives the value that stands for the commitment, which is that of the first device. */
    fun agree(commitment: String, value: String) =
        SessionCall(
            agree,
            buildJsonObject {
                put("commitment", commitment)
                put("value", value)
            },
        )

    private val answer = SessionMethod("access.answer") { Unit }

    /** Ends the request with the person's answer. */
    fun answer(request: String, outcome: AccessOutcome) =
        SessionCall(
            answer,
            buildJsonObject {
                put("request", request)
                put("letIn", requireNotNull(outcome.letIn))
                put("done", ids(outcome.done))
                putJsonArray("problems") {
                    for ((id, reason) in outcome.problems) addJsonObject {
                        put("id", id)
                        put("reason", reason)
                    }
                }
            },
        )

    private fun <T> read(event: Event, read: (Fields) -> T): T? =
        try {
            read(Fields(event.data, ""))
        } catch (_: JsonReadException) {
            null
        }

    /** The requests in a [CHANGED] event, or null when they cannot be read. */
    fun changed(event: Event): List<AccessRequest>? = read(event, ::readWaiting)

    /** What happened to a request of this device. */
    sealed interface Heard {
        val request: String

        data class Offered(override val request: String, val value: String) : Heard

        data class Ended(override val request: String, val outcome: AccessOutcome) : Heard
    }

    /** Null for another event, and for one that cannot be read. */
    fun heard(event: Event): Heard? =
        when (event.name) {
            OFFERED ->
                read(event) {
                    Heard.Offered(
                        it.matching("request", requestPattern),
                        it.matching("value", bytes32),
                    )
                }
            ENDED ->
                read(event) { data ->
                    Heard.Ended(
                        data.matching("request", requestPattern),
                        AccessOutcome(
                            if ("letIn" in data.json) data.boolean("letIn") else null,
                            data.ids("done"),
                            data.list("problems", max = MAX_COMPUTERS) {
                                val reason = it.string("reason")
                                if (reason.length > MAX_REASON_LENGTH)
                                    invalid(it.at("reason"), "too long")
                                AccessOutcome.Problem(it.matching("id", serverId), reason)
                            },
                        ),
                    )
                }
            else -> null
        }
}
