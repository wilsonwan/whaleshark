package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val PUBLIC_KEY_BYTES = 32

/** The protocol's limit for `phones.introduce`. */
private const val MAX_SENT_NAME = 1024
private const val MAX_FAILURE_LENGTH = 1000

object Phones {
    const val FEATURE = "phones"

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
    class Lists(private val listed: List<Listed>, private val byHand: List<ByHand>) {
        /** The names of the phones that are connected now, the latest first. */
        val connected: List<String>
            get() {
                val here = byHand.mapNotNull { it.key }.toSet()
                val known = listed.mapNotNull { it.key }.toSet()
                return listed
                    .filter { (it.connected || it.key in here) && it.device != "computer" }
                    .sortedWith(
                        compareByDescending<Listed> { it.lastConnectedAt ?: 0 }.thenBy { it.name }
                    )
                    .map { it.name } +
                    byHand
                        .filter { it.key == null || it.key !in known }
                        .distinctBy { it.key ?: it.id }
                        .map { it.name }
                        .sorted()
            }
    }

    class Listed
    internal constructor(
        val name: String,
        val lastConnectedAt: Long?,
        val connected: Boolean,
        val key: String?,
        val device: String?,
    )

    class ByHand internal constructor(val id: Long, val name: String, val key: String?)

    private const val MAX_NAME = 64

    private fun readLists(data: Fields) =
        Lists(
            data.array("phones").mapIndexed { index, value ->
                val phone = Fields(readObject(value, data.at("phones[$index]")), "phones[$index]")
                Listed(
                    phone.text("name", MAX_NAME),
                    phone.nullable("lastConnectedAt", ::readCount),
                    phone.boolean("connected"),
                    phone.optional("key", ::readString),
                    phone.optional("device", ::readString),
                )
            },
            data.optional("byHand", ::readArray).orEmpty().mapIndexed { index, value ->
                val phone = Fields(readObject(value, data.at("byHand[$index]")), "byHand[$index]")
                ByHand(
                    phone.count("id"),
                    phone.text("name", MAX_NAME),
                    phone.optional("key", ::readString),
                )
            },
        )

    val subscribe = SessionMethod("phones.subscribe", ::readLists)

    /** Asks for the phones that a server which announced [FEATURE] lets in, and for each change. */
    fun subscribe(): SessionCall<Lists> = SessionCall(subscribe, buildJsonObject {})

    /** The phones after a change, or null when the event is about something else. */
    fun readChanged(event: Event): Lists? =
        if (event.name == "phones.changed") readLists(Fields(event.data, "data")) else null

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
