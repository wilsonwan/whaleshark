package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class McpHostTest {
    @Test
    fun onlyDeclaredOriginsReachTheNetwork() {
        val policy =
            McpPolicy(
                listOf(
                    "https://static.example:443/",
                    "https://page.invalid",
                    "https://*.example",
                    "file:///a",
                    "https://x/a",
                    "wss://x",
                    "https://a@b",
                ),
                listOf("wss://live.example:8443", "https://data.example", "http://else"),
            )
        assertEquals(listOf("https://static.example"), policy.resources)
        assertEquals(listOf("wss://live.example:8443", "https://data.example"), policy.connections)
        assertTrue(policy.allows("https://static.example/icon.png"))
        assertFalse(policy.allows("https://static.example.other/"))
        assertFalse(policy.allows("https://static.example:444/"))
        assertTrue("connect-src wss://live.example:8443 https://data.example;" in policy.csp)
        assertTrue("frame-src 'none'" in policy.csp)
        assertTrue("connect-src 'none'" in McpPolicy().csp)
    }

    private val sent = mutableListOf<JsonObject>()
    private val calls = mutableListOf<McpAppCall>()
    private val actions = mutableListOf<String>()
    private val confirm = "aab164ff-c062-4f74-9def-947abd645e13"
    private val result = buildJsonObject { put("count", 2) }

    private fun CoroutineScope.host() =
        McpHost(
            this,
            McpAppPage(input = result, result = result),
            { true },
            {
                calls.add(it)
                if (it.name == "wait") awaitCancellation()
                if (it.approval == null) McpAppPage(confirm = confirm)
                else McpAppPage(result = result)
            },
            actions::add,
            actions::add,
            { sent.add(Json.parseToJsonElement(it).jsonObject) },
        )

    private fun McpHost.start() {
        context(true, null)
        receive(
            """{"jsonrpc":"2.0","id":0,"method":"ui/initialize","params":{"appInfo":{"name":"Trips","version":"1"},"appCapabilities":{},"protocolVersion":"2026-01-26"}}"""
        )
        receive("""{"jsonrpc":"2.0","method":"ui/notifications/initialized"}""")
    }

    private fun McpHost.call(
        id: String,
        params: String = """{"name":"book","arguments":{"seats":2}}""",
        method: String = "tools/call",
    ) = receive("""{"jsonrpc":"2.0","id":$id,"method":"$method","params":$params}""")

    @Test
    fun handshakeIdsLimitsAndUnknownRequests() = runTest {
        val host = host()
        host.call("0")
        assertTrue("error" in sent.single())
        host.start()
        assertTrue(host.ready)
        assertEquals(result, sent.last()["params"])
        assertEquals(result, sent[2].getValue("params").jsonObject["arguments"])
        host.receive(
            """{"jsonrpc":"2.0","method":"ui/notifications/size-changed","params":{"height":700}}"""
        )
        assertEquals(640, host.height)
        host.call("9007199254740992")
        host.call("\"" + "x".repeat(129) + "\"")
        host.call("1", """{"name":"bad name"}""")
        host.call("2", """{"name":"book","approval":"$confirm"}""")
        host.call("3", """{"name":"book","arguments":[]}""")
        host.call("4", method = "ui/notifications/sandbox-resource-ready")
        host.call("5", """{"url":"https://user@books.example"}""", "ui/open-link")
        host.call("6", """{"name":"book","arguments":{"x":"${"é".repeat(33000)}"}}""")
        host.call(
            "7",
            """{"role":"user","content":{"type":"text","text":"${"a".repeat(8193)}"}}""",
            "ui/message",
        )
        testScheduler.runCurrent()
        assertTrue(calls.isEmpty())
        assertNull(host.question)
        repeat(17) { host.call("$it") }
        host.call("0")
        testScheduler.runCurrent()
        assertEquals(16, calls.size)
        assertTrue("error" in sent.last())
        host.disconnect()
    }

    @Test
    fun confirmationIsBoundToTheExactCallAndUsedOnce() = runTest {
        val host = host()
        host.start()
        host.call("1")
        testScheduler.runCurrent()
        val question = checkNotNull(host.question)
        assertEquals("Run book?", question.title)
        assertEquals(calls.single().arguments, Json.parseToJsonElement(question.text))
        question.answer(true)
        question.answer(true)
        testScheduler.runCurrent()
        assertEquals(calls.first().copy(approval = confirm), calls[1])
        assertEquals(result, sent.last()["result"])
        host.call("1")
        testScheduler.runCurrent()
        question.answer(true)
        checkNotNull(host.question).answer(false)
        testScheduler.runCurrent()
        assertEquals(3, calls.size)
        assertNull(calls.last().approval)
        assertTrue("error" in sent.last())
    }

    @Test
    fun disconnectRefusesBothAQuestionAndAnOutstandingCall() = runTest {
        val host = host()
        host.start()
        host.call("1")
        host.call("2", """{"name":"wait"}""")
        testScheduler.runCurrent()
        val question = checkNotNull(host.question)
        host.disconnect()
        question.answer(true)
        testScheduler.runCurrent()
        assertNull(host.question)
        assertEquals(2, calls.size)
        assertEquals(
            setOf("1", "2"),
            sent.filter { "error" in it }.map { it["id"].toString() }.toSet(),
        )
        val again = host()
        again.start()
        assertTrue(again.ready)
        assertNull(again.question)
    }

    @Test
    fun linksAndWordsNeedTheirOwnAnswer() = runTest {
        assertFalse(offersApps(listOf("mcp-edits")))
        val host = host()
        host.start()
        host.call("1", """{"url":"https://books.example"}""", "ui/open-link")
        host.call(
            "\"1\"",
            """{"role":"user","content":[{"type":"text","text":"Two seats"}]}""",
            "ui/message",
        )
        testScheduler.runCurrent()
        assertTrue(actions.isEmpty())
        checkNotNull(host.question).answer(false)
        testScheduler.runCurrent()
        checkNotNull(host.question).answer(true)
        testScheduler.runCurrent()
        assertEquals(listOf("Two seats"), actions)
    }
}
