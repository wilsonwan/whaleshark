package io.github.wilsonwan.whaleshark.protocol

import java.io.ByteArrayOutputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals

/** The server's side of a connection: it feeds the client bytes and reads what it wrote. */
class FakeServer(appVersion: String = "1.2.3") {
    private val output = ByteArrayOutputStream()
    val connection = ClientConnection({ output.write(it) }, appVersion)

    val bytesWritten: Int
        get() = output.size()

    /** The messages the client wrote, after its preamble. */
    val sent: List<JsonObject>
        get() {
            val bytes = output.toByteArray()
            assertArrayEquals(wirePreamble, bytes.copyOf(wirePreamble.size))
            val messages = mutableListOf<JsonObject>()
            var offset = wirePreamble.size
            while (offset < bytes.size) {
                val length =
                    (0 until 4).fold(0) { n, i ->
                        (n shl 8) or (bytes[offset + i].toInt() and 0xff)
                    }
                assertEquals(0x01, bytes[offset + 4].toInt())
                val body = bytes.copyOfRange(offset + 5, offset + 4 + length)
                messages += Json.parseToJsonElement(body.decodeToString()).jsonObject
                offset += 4 + length
            }
            return messages
        }

    val lastSent: JsonObject
        get() = sent.last()

    fun open() = connection.open()

    /** Opens the connection and answers with the server's preamble and [hello]. */
    fun accept(hello: String = SERVER_HELLO) {
        open()
        connection.receive(wirePreamble + messageFrame(hello))
    }

    /** Sends the messages in one piece of the stream. */
    fun send(vararg messages: String) {
        val piece = ByteArrayOutputStream()
        messages.forEach { piece.write(messageFrame(it)) }
        connection.receive(piece.toByteArray())
    }

    fun receive(bytes: ByteArray) = connection.receive(bytes)
}
