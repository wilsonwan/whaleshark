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

    /** Lets the device that has [key] in, after the person said so on this phone. */
    fun letIn(key: String, name: String): SessionCall<LetIn> =
        SessionCall(
            letIn,
            buildJsonObject {
                put("key", key)
                put("name", name)
            },
        )
}
