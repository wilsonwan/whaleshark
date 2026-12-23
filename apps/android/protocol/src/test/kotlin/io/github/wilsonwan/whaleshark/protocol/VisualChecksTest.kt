package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class VisualChecksTest {
    private val requests =
        ExportedExamples.table("messages").objects("request").filter {
            it.str("method") == VisualChecks.METHOD
        }
    private val replies =
        ExportedExamples.table("messages").objects("reply").filter {
            (it["result"] as? JsonObject)?.get("moreErrors") != null
        }

    private fun read(params: JsonElement) =
        VisualChecks.read(Request(1, VisualChecks.METHOD, params))

    private fun sent(reply: Reply): JsonObject {
        val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH)
        decoder.push(PREAMBLE + encodeMessage(reply))
        val body = (decoder.next() as DecodeResult.Message).body
        return Json.parseToJsonElement(body.decodeToString()).jsonObject
    }

    private fun result(seen: VisualSeen) = sent(VisualChecks.reply(1, seen)).obj("result")

    @Test
    fun theExamplesOfTheRequestAreRead() {
        val (small, dark) = requests.map { read(it.getValue("params")) }
        val page = "0190a5c8-1111-7000-8000-000000000001"
        assertEquals(VisualCheck("s", page, 360, 0, null), small)
        assertEquals(VisualCheck("s", page, 760, 1200, true), dark)
        val light = requests.first().obj("params").with("scheme", JsonPrimitive("light"))
        assertEquals(false, read(light)!!.dark)
    }

    @Test
    fun aRequestOutsideTheLimitsIsNotRead() {
        val params = requests.last().obj("params")
        for ((key, values) in
            mapOf(
                "session" to listOf(JsonPrimitive(""), JsonPrimitive("s".repeat(201))),
                "page" to listOf(JsonPrimitive("a/b"), JsonPrimitive("")),
                "width" to listOf(199, 1601, 360.5).map(::JsonPrimitive),
                "pictureHeight" to listOf(-1, 2001).map(::JsonPrimitive),
                "scheme" to listOf(JsonPrimitive("sepia"), JsonNull),
            )) for (value in values) assertNull("$key $value", read(params.with(key, value)))
        for (key in params.keys - "scheme") assertNull(key, read(JsonObject(params - key)))
        assertNull(read(JsonPrimitive(1)))
        for (width in listOf(200, 1600)) assertNotNull(
            read(params.with("width", JsonPrimitive(width)))
        )
    }

    @Test
    fun theExamplesOfTheReplyAreWritten() {
        val error = VisualError("Uncaught ReferenceError: chart is not defined", 12)
        val picture = Base64.getDecoder().decode("/9j/2wBDAAEB")
        val seen =
            listOf(
                VisualSeen(false, listOf(error), 0, VisualEnd.Drawn(812, 360, null)),
                VisualSeen(true, emptyList(), 0, VisualEnd.Drawn(300, 900, picture)),
                VisualSeen(
                    false,
                    listOf(VisualError("Slow", null)),
                    3,
                    VisualEnd.Fault.UNRESPONSIVE,
                ),
            )
        assertEquals(replies.map { it.obj("result") }, seen.map(::result))
    }

    @Test
    fun whatAPageSaysAndDrawsIsBounded() {
        val wild = "\ud800" + "🐋".repeat(400) + "x".repeat(1_000_000)
        val errors = List(9) { VisualError(wild, if (it == 0) 0 else it) }
        val end = VisualEnd.Drawn(-1, 2_000_000, ByteArray(ProtocolLimits.MAX_PICTURE_BYTES + 1))
        val result = result(VisualSeen(false, errors, 7, end))
        val written = result.objects("errors")
        assertEquals(ProtocolLimits.MAX_PAGE_ERRORS, written.size)
        assertEquals("🐋".repeat(299), written.first().str("text"))
        assertNull(written.first()["line"])
        assertEquals(JsonPrimitive(1), written[1]["line"])
        assertEquals(JsonPrimitive(0), result["height"])
        assertEquals(JsonPrimitive(1_000_000), result["contentWidth"])
        assertEquals(JsonNull, result["picture"])
        val long = result(VisualSeen(false, listOf(VisualError("é".repeat(999), 1)), 0, end))
        assertEquals("é".repeat(300), long.objects("errors").single().str("text"))
    }

    @Test
    fun onlyTheEventThatCancelsNamesARequest() {
        fun event(name: String, id: JsonElement) = Event(name, JsonObject(mapOf("id" to id)))
        assertEquals(4L, VisualChecks.cancelled(event("browser.cancel", JsonPrimitive(4))))
        assertNull(VisualChecks.cancelled(event("browser.cancel", JsonPrimitive("4"))))
        assertNull(VisualChecks.cancelled(event("other", JsonPrimitive(4))))
    }

    @Test
    fun aRequestIsHeardAndAnsweredWhileTheConnectionLasts() {
        val server = FakeServer()
        server.accept()
        val heard = mutableListOf<Request>()
        server.connection.addRequestListener { heard += it }
        server.send(requests.first().toString())
        assertEquals(4L, heard.single().id)
        server.connection.reply(VisualChecks.failure(4))
        assertEquals("failed", server.lastSent.obj("error").str("code"))
        val count = server.sent.size
        server.connection.close()
        server.connection.reply(VisualChecks.failure(4))
        assertEquals(count, server.sent.size)
    }
}
