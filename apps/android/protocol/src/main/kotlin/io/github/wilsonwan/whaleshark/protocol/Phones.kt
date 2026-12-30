package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val PUBLIC_KEY_BYTES = 32

/** The protocol's limit for `phones.introduce`. */
private const val MAX_SENT_NAME = 1024
private const val MAX_FAILURE_LENGTH = 1000

object Phones {
    const val FEATURE = "phones"

    const val SIGN_OUT = "phone-sign-out"
    const val PAIRING_ENDED = "pairing_ended"

    const val NAMES = "phone-names"

    val arrived = SessionMethod("phones.arrived") { Unit }

    /** Says that this phone scanned the code of [oneTimeKey] and got in without it. */
    fun arrived(oneTimeKey: ByteArray): SessionCall<Unit> {
        require(oneTimeKey.size == PUBLIC_KEY_BYTES)
        val encoded = Base64.getEncoder().encodeToString(oneTimeKey)
        return SessionCall(arrived, buildJsonObject { put("oneTimeKey", encoded) })
    }

    val introduce = SessionMethod("phones.introduce") { Unit }

    /**
     * Tells a server that announced [NAMES] what this phone calls itself, and its Ed25519 public
     * key, by which it is the same phone on every computer.
     */
    fun introduce(name: String, publicKey: ByteArray? = null): SessionCall<Unit> {
        require(publicKey == null || publicKey.size == PUBLIC_KEY_BYTES)
        return SessionCall(
            introduce,
            buildJsonObject {
                put("name", name.take(MAX_SENT_NAME))
                publicKey?.let { put("key", Base64.getEncoder().encodeToString(it)) }
            },
        )
    }

    /** The devices of a server's list. [byHand] are connected without a line that it wrote. */
    class Lists(
        val listed: List<Listed>,
        val byHand: List<ByHand>,
        val currentId: String?,
        val knowsCurrent: Boolean,
    ) {
        /** One device per known key. Pairings without a key always stand alone. */
        val devices: List<Device> = run {
            val paired = listed.withIndex().groupBy { it.value.key ?: "listed ${it.index}" }
            val manual = byHand.groupBy { it.key ?: "hand ${it.id}" }
            (paired.keys + manual.keys).map { group ->
                val entries = paired[group].orEmpty().map { it.value }
                Device(
                    entries,
                    manual[group]?.first(),
                    currentId != null && entries.any { it.id == currentId },
                )
            }
        }

        /** The names of the phones that are connected now, the latest first. */
        val connected: List<String>
            get() =
                devices
                    .filter { it.connected && !it.computer }
                    .sortedWith(
                        compareBy<Device> { it.pairings.isEmpty() }
                            .thenByDescending { it.lastConnectedAt ?: 0 }
                            .thenBy { it.name }
                    )
                    .map { it.name }
    }

    class Device
    internal constructor(
        val pairings: List<Listed>,
        val byHand: ByHand?,
        val current: Boolean,
    ) {
        val name = pairings.firstOrNull()?.name ?: checkNotNull(byHand).name
        val computer = byHand?.device == "computer" || pairings.any { it.device == "computer" }
        val connected = byHand != null || pairings.any { it.connected }
        val lastConnectedAt = pairings.mapNotNull { it.lastConnectedAt }.maxOrNull()
        val byHub = pairings.any { it.byHub }
    }

    class Listed
    internal constructor(
        val id: String?,
        val name: String,
        val addedAt: Long?,
        val lastConnectedAt: Long?,
        val connected: Boolean,
        val key: String?,
        val device: String?,
        val byHub: Boolean,
    )

    class ByHand
    internal constructor(val id: Long, val name: String, val key: String?, val device: String?)

    private const val MAX_NAME = 64
    private val phoneId = Regex("[0-9a-f]{32}")

    private fun readId(value: JsonElement, path: String) =
        readString(value, path).also {
            if (!phoneId.matches(it)) invalid(path, "expected a pairing id")
        }

    private fun readLists(data: Fields) =
        Lists(
            data.array("phones").mapIndexed { index, value ->
                val phone = Fields(readObject(value, data.at("phones[$index]")), "phones[$index]")
                Listed(
                    phone.optional("id", ::readId),
                    phone.text("name", MAX_NAME),
                    phone.nullable("addedAt", ::readCount),
                    phone.nullable("lastConnectedAt", ::readCount),
                    phone.boolean("connected"),
                    phone.optional("key", ::readString),
                    phone.optional("device", ::readString),
                    phone.optional("byHub", ::readBoolean) == true,
                )
            },
            data.optional("byHand", ::readArray).orEmpty().mapIndexed { index, value ->
                val phone = Fields(readObject(value, data.at("byHand[$index]")), "byHand[$index]")
                ByHand(
                    phone.count("id"),
                    phone.text("name", MAX_NAME),
                    phone.optional("key", ::readString),
                    phone.optional("device", ::readString),
                )
            },
            data.nullable("currentId", ::readId),
            "currentId" in data.json,
        )

    val subscribe = SessionMethod("phones.subscribe", ::readLists)

    /** Asks for the phones that a server which announced [FEATURE] lets in, and for each change. */
    fun subscribe(): SessionCall<Lists> = SessionCall(subscribe, buildJsonObject {})

    /** The phones after a change, or null when the event is about something else. */
    fun readChanged(event: Event): Lists? =
        if (event.name == "phones.changed") readLists(Fields(event.data, "data")) else null

    sealed interface Revocation {
        val keyElsewhere: Boolean
    }

    data class Removed(override val keyElsewhere: Boolean) : Revocation

    val remove = SessionMethod("phones.remove") { Removed(it.boolean("keyElsewhere")) }

    fun remove(id: String): SessionCall<Removed> {
        require(phoneId.matches(id))
        return SessionCall(remove, buildJsonObject { put("id", id) })
    }

    data class SignedOut(
        val removed: Long,
        override val keyElsewhere: Boolean,
        val keptByHub: Long,
    ) : Revocation

    val signOutOthers =
        SessionMethod("phones.signOutOthers") {
            SignedOut(it.count("removed"), it.boolean("keyElsewhere"), it.count("keptByHub"))
        }

    fun signOutOthers() = SessionCall(signOutOthers, buildJsonObject {})

    /** [problem] says to the person why the device is not let in, and is null when it is. */
    class LetIn(val problem: String?)

    private val letIn =
        SessionMethod("phones.letIn") { data ->
            when (data.string("state")) {
                "let-in" -> LetIn(null)
                "failed" -> LetIn(data.text("message", MAX_FAILURE_LENGTH))
                else -> invalid(data.at("state"), "unexpected state")
            }
        }

    /** Lets the device that has [key] in, after the person said so in this app, which is [by]. */
    fun letIn(key: String, name: String, by: String): SessionCall<LetIn> =
        SessionCall(
            letIn,
            buildJsonObject {
                put("key", key)
                put("name", name)
                put("by", by)
            },
        )
}
