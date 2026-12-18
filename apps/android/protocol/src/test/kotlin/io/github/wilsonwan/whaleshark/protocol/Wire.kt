package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

val wirePreamble = "WHALESHARK\n".encodeToByteArray()

const val SERVER_HELLO =
    """{"type":"hello","protocol":1,"features":[],"app":{"name":"whaleshark-server","version":"1.0.0"}}"""

fun header(length: Long) = ByteArray(4) { (length shr (8 * (3 - it))).toByte() }

fun frame(kind: Int, body: ByteArray) = header(1L + body.size) + byteArrayOf(kind.toByte()) + body

fun messageFrame(json: String) = frame(0x01, json.encodeToByteArray())

fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
