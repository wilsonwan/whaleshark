package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val PUBLIC_KEY_BYTES = 32

object Phones {
    const val FEATURE = "phones"

    val arrived = SessionMethod("phones.arrived") { Unit }

    /** Says that this phone scanned the code of [oneTimeKey] and got in without it. */
    fun arrived(oneTimeKey: ByteArray): SessionCall<Unit> {
        require(oneTimeKey.size == PUBLIC_KEY_BYTES)
        val encoded = Base64.getEncoder().encodeToString(oneTimeKey)
        return SessionCall(arrived, buildJsonObject { put("oneTimeKey", encoded) })
    }
}
