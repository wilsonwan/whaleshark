package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SecretTest {
    private val secret = RequestDetails.Secret("Token", null)

    @Test
    fun onlySecretItemsRequireExactlyTheEnvelopeAndFourRequestFields() {
        val items = itemExamples.filter {
            it.str("kind") == "request" && it.obj("details").str("kind") == "secret"
        }
        assertEquals(
            RequestOutcome.entries.toSet(),
            items.map { (it.item().content as ItemContent.Request).outcome }.toSet(),
        )
        for (item in items) {
            for (key in
                listOf(
                    "value",
                    "choice",
                    "answers",
                    "trusted",
                    "answeredBy",
                    "future",
                )) assertEquals(ItemContent.Unknown, item.with(key, "extra").item().content)
            val details = item.obj("details")
            fun read(fields: JsonObject) = item.with("details", fields).item().content
            assertEquals(ItemContent.Unknown, read(JsonObject(details - "reason")))
            assertEquals(ItemContent.Unknown, read(details.with("kind", "later")))
            assertTrue(
                read(details.with("reason", JsonNull).with("extra", "future"))
                    is ItemContent.Request
            )
            for ((key, limit) in mapOf("label" to 100, "reason" to 1000)) for (n in
                listOf(0, 1, limit, limit + 1)) assertEquals(
                n in 1..limit,
                read(details.with(key, "🐋".repeat(n))) is ItemContent.Request,
            )
        }
    }

    @Test
    fun privateProgramKeysKeepTheSameAnswerAndCheckBothLimits() {
        val destination = McpDestination("notes", "project", "NOTES_KEY")
        val key = secret.copy(mcp = destination)
        val item = itemExamples.first {
            it.str("kind") == "request" && it.obj("details").str("kind") == "secret"
        }
        val fields =
            item
                .obj("details")
                .with(
                    "mcp",
                    buildJsonObject {
                        put("name", destination.name)
                        put("variable", destination.variable)
                        put("scope", destination.scope)
                    },
                )
        fun read(raw: JsonObject) =
            (item.with("details", raw).item().content as ItemContent.Request).details
                as RequestDetails.Secret
        val pending = read(fields)
        assertEquals(destination, pending.mcp)
        assertNull(pending.mcpSaveFailed)
        val details = read(fields.with("mcpSaveFailed", JsonPrimitive(true)))
        assertEquals(destination, details.mcp)
        assertEquals(true, details.mcpSaveFailed)
        for (value in listOf(null, "abcd", "é".repeat(4096))) assertEquals(
            answerSecret("s", "r", secret, value).params,
            answerSecret("s", "r", key, value).params,
        )
        for (value in listOf("abc", "abc\u0001", "é".repeat(4097))) assertThrows(
            IllegalArgumentException::class.java
        ) {
            answerSecret("s", "r", key, value)
        }
    }

    @Test
    fun buildersAreDisjointAndTheLargestEscapedAnswerFits() {
        for (answer in
            listOf(
                Answer.Dismiss,
                Answer.Approval("yes"),
                Answer.Trust(true),
                Answer.Questions(emptyList()),
            )) assertThrows(IllegalArgumentException::class.java) {
            answerRequest("s", "r", secret, answer)
        }
        for (details in
            itemExamples
                .mapNotNull { (it.item().content as? ItemContent.Request)?.details }
                .filterNot { it is RequestDetails.Secret }) for (value in
            listOf(null, "test")) assertThrows(IllegalArgumentException::class.java) {
            answerSecret("s", "r", details, value)
        }
        for (bad in listOf("", "🐋ab", "abc\u0000", "é".repeat(4096) + "a")) assertThrows(
            IllegalArgumentException::class.java
        ) {
            answerSecret("s", "r", secret, bad)
        }
        for (value in listOf(null, " 🐋a ", "é".repeat(4096), "\u0001".repeat(8192))) {
            val session = "\u0001".repeat(200)
            val request = "r".repeat(64)
            val call = answerSecret(session, request, secret, value)
            assertSame(SessionMethods.answer, call.method)
            assertTrue(
                call.params ==
                    buildJsonObject {
                        put("session", session)
                        put("request", request)
                        putJsonObject("answer") {
                            put("kind", "secret")
                            put("value", value)
                        }
                    }
            )
            assertTrue(
                encodeMessage(Request(MAX_SAFE_INTEGER, call.method.name, call.params)).size <=
                    65536
            )
        }
    }

    @Test
    fun anEchoNeverReachesDiagnostics() = runTest {
        val marker = "invented-for-diagnostics"
        val call = answerSecret("s", "r", secret, marker)
        assertFalse(marker in Request(0, call.method.name, call.params).toString())
        assertFalse(marker in call.toString())
        val server = FakeServer()
        server.accept()
        for ((id, code) in
            listOf(marker, "request_closed", "not_found", "invalid_params", "internal")
                .withIndex()) {
            val result =
                async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { server.connection.call(call.method.name, call.params) }
                }
            server.receive(encodeMessage(Reply.Failure(id.toLong(), ReplyError(code, marker))))
            val error = result.await().exceptionOrNull() as CallException
            assertFalse(marker in error.stackTraceToString())
            assertFalse(marker in error.failure.toString())
            assertFalse(marker in server.connection.state.value.toString())
            assertEquals(
                if (code == marker) "internal" else code,
                (error.failure as CallFailure.Server).error.code,
            )
        }
    }

    @Test
    fun builderCountsThreeBytesForEachUnpairedSurrogate() {
        for (unit in listOf('\ud800', '\udfff')) {
            val maximum = "a".repeat(8189) + unit
            assertTrue(validSecret(maximum))
            for (extra in listOf("b", "bc")) assertThrows(IllegalArgumentException::class.java) {
                answerSecret("s", "r", secret, maximum + extra)
            }
        }
    }
}
