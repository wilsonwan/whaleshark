package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpStatus
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMcp
import io.github.wilsonwan.whaleshark.sessions.calls
import io.github.wilsonwan.whaleshark.sessions.string
import io.github.wilsonwan.whaleshark.sessions.testActions
import java.net.InetAddress
import java.net.Socket
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class McpSignInTest {
    private val servers = ScriptedMcp().apply { has("docs", ScriptedMcp.remote(signIn = true)) }
    private val receivers = mutableListOf<McpReceiver>()
    private lateinit var fake: FakeMachine
    private lateinit var signIn: McpSignIn
    private var held = 0
    private var left = 0

    @After fun close() = receivers.forEach { it.close() }

    private suspend fun TestScope.prepared(): McpServer {
        fake = FakeMachine(backgroundScope).apply { mcpServers(servers) }
        fake.connect()
        signIn =
            McpSignIn(
                fake,
                testActions(fake),
                backgroundScope,
                testScheduler.timeSource,
                StandardTestDispatcher(testScheduler),
            ) {
                McpReceiver().also { receivers += it }
            }
        signIn.keepOpen = {
            held++
            { held-- }
        }
        signIn.leaveBrowser = { left++ }
        return server()
    }

    private fun server() = checkNotNull(fake.directory.snapshot.value.mcp()).servers.single()

    private val step
        get() = signIn.state.value?.step

    private fun redirect() = receivers.last().redirect

    private fun port() = redirect().substringAfter("127.0.0.1:").substringBefore('/').toInt()

    private fun portCloses() = assertPortCloses(port())

    private fun browserReturns(query: String): String {
        val address = redirect().removePrefix("http://")
        val host = address.substringBefore('/')
        return Socket(InetAddress.getByName("127.0.0.1"), host.substringAfter(':').toInt()).use {
            it.soTimeout = 5000
            it.getOutputStream()
                .write(
                    "GET /${address.substringAfter('/')}?$query HTTP/1.1\r\nHost: $host\r\n\r\n"
                        .toByteArray()
                )
            it.getInputStream().readBytes().decodeToString()
        }
    }

    private fun TestScope.waitsForTheBrowser(server: McpServer) {
        signIn.start(server)
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Waiting(opened = false), step)
    }

    private fun TestScope.until(met: () -> Boolean) {
        repeat(500) {
            testScheduler.runCurrent()
            if (met()) return
            Thread.sleep(10)
        }
        throw AssertionError("$step")
    }

    private fun TestScope.endsWith(problem: McpSignInProblem, tellsServer: Boolean) {
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Ended(problem), step)
        assertFalse(signIn.running)
        portCloses()
        assertEquals(0, held)
        assertNull(signIn.takePage())
        assertEquals(if (tellsServer) 1 else 0, fake.calls("mcp.signInCancel").size)
    }

    @Test
    fun aSignInGoesFromThePageToTheServerAndLeavesNothingOpen() = runTest {
        val server = prepared()
        assertEquals(McpStatus.NEEDS_SIGN_IN, server.status)
        waitsForTheBrowser(server)
        assertEquals(redirect(), fake.calls("mcp.signInStart").single().string("redirect"))
        assertEquals(1, held)
        assertTrue(checkNotNull(signIn.takePage()).startsWith(ScriptedMcp.PAGE))
        assertEquals(McpSignInStep.Waiting(opened = true), step)
        assertNotNull(signIn.takePage())
        assertFalse(servers.state in "${signIn.state.value}")
        assertTrue(browserReturns("code=abc&state=${"t".repeat(43)}").startsWith("HTTP/1.1 404"))
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Waiting(opened = true), step)
        var code: String? = null
        fake.inspectSecret = { code = (it as JsonPrimitive).content }
        assertTrue(browserReturns("code=abc&state=${servers.state}").startsWith("HTTP/1.1 200"))
        until { step == null }
        assertEquals("abc", code)
        assertEquals(servers.state, fake.calls("mcp.signInFinish").single().string("state"))
        testScheduler.runCurrent()
        assertEquals(McpStatus.OK, server().status)
        assertEquals(1, left)
        assertEquals(0, held)
        portCloses()
        assertTrue(fake.calls("mcp.signInCancel").isEmpty())
    }

    @Test
    fun cancelClosesThePortAndTellsTheServer() = runTest {
        waitsForTheBrowser(prepared())
        signIn.cancel()
        testScheduler.runCurrent()
        assertNull(step)
        portCloses()
        assertEquals(0, held)
        assertEquals("m0", fake.calls("mcp.signInCancel").single().string("server"))
    }

    @Test
    fun cancelWhileTheServerLooksForTheSignInTellsItToo() = runTest {
        val server = prepared()
        val gate = fake.hold("mcp.signInStart")
        signIn.start(server)
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Starting, step)
        signIn.cancel()
        testScheduler.runCurrent()
        portCloses()
        assertEquals(1, fake.calls("mcp.signInCancel").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(step)
    }

    @Test
    fun aNewSignInWaitsUntilTheServerKnowsThatTheLastOneEnded() = runTest {
        val server = prepared()
        waitsForTheBrowser(server)
        val gate = fake.hold("mcp.signInCancel")
        signIn.cancel()
        signIn.start(server)
        testScheduler.runCurrent()
        assertEquals(1, fake.calls("mcp.signInStart").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, fake.calls("mcp.signInStart").size)
        assertEquals(McpSignInStep.Waiting(opened = false), step)
    }

    @Test
    fun itEndsAfterTenMinutes() = runTest {
        waitsForTheBrowser(prepared())
        testScheduler.advanceTimeBy(9.minutes + 59.seconds)
        assertEquals(McpSignInStep.Waiting(opened = false), step)
        testScheduler.advanceTimeBy(1.seconds)
        endsWith(McpSignInProblem.EXPIRED, tellsServer = true)
    }

    @Test
    fun itEndsWhenTheServerDoesNotAnswer() = runTest {
        val server = prepared()
        fake.hold("mcp.signInStart")
        signIn.start(server)
        testScheduler.advanceTimeBy(134.seconds)
        assertEquals(McpSignInStep.Starting, step)
        testScheduler.advanceTimeBy(1.seconds)
        endsWith(McpSignInProblem.EXPIRED, tellsServer = true)
    }

    @Test
    fun anEndLeavesAPageThatWasOpened() = runTest {
        val server = prepared()
        waitsForTheBrowser(server)
        assertNotNull(signIn.takePage())
        testScheduler.advanceTimeBy(10.minutes)
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Ended(McpSignInProblem.EXPIRED), step)
        assertEquals(1, left)
        waitsForTheBrowser(server)
        assertNotNull(signIn.takePage())
        browserReturns("error=access_denied&state=${servers.state}")
        until { step == McpSignInStep.Ended(McpSignInProblem.REFUSED) }
        assertEquals(2, left)
        waitsForTheBrowser(server)
        assertNotNull(signIn.takePage())
        signIn.cancel()
        testScheduler.runCurrent()
        assertEquals(2, left)
    }

    @Test
    fun aLostConnectionEndsIt() = runTest {
        waitsForTheBrowser(prepared())
        fake.drop()
        endsWith(McpSignInProblem.LOST, tellsServer = false)
        assertEquals(0, left)
        fake.connect()
        endsWith(McpSignInProblem.LOST, tellsServer = false)
    }

    @Test
    fun aSignInThatWorkedAlthoughTheReplyWasLostIsNoFailure() = runTest {
        waitsForTheBrowser(prepared())
        fake.hold("mcp.signInFinish")
        browserReturns("code=abc&state=${servers.state}")
        until { fake.calls("mcp.signInFinish").isNotEmpty() }
        fake.drop()
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Ended(McpSignInProblem.LOST), step)
        fake.connect()
        testScheduler.runCurrent()
        assertNull(step)
    }

    @Test
    fun withoutAConnectionNothingStarts() = runTest {
        val server = prepared()
        fake.drop()
        signIn.start(server)
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Ended(McpSignInProblem.LOST), step)
        assertTrue(receivers.isEmpty())
        signIn.cancel()
        assertNull(step)
    }

    @Test
    fun aRefusalInTheBrowserEndsIt() = runTest {
        waitsForTheBrowser(prepared())
        browserReturns("error=access_denied&state=${servers.state}")
        until { step is McpSignInStep.Ended }
        endsWith(McpSignInProblem.REFUSED, tellsServer = true)
        assertEquals(1, left)
        assertTrue(fake.calls("mcp.signInFinish").isEmpty())
    }

    @Test
    fun anAnswerWithoutTheIssuerThatWasAnnouncedIsNotUsedAndTheNextOneCanBe() = runTest {
        val server = prepared()
        servers.signInPage = { servers.signIn(it, issuerExpected = true) }
        waitsForTheBrowser(server)
        val answer = "code=abc&state=${servers.state}"
        assertTrue(browserReturns("$answer&iss=https://x.example").startsWith("HTTP/1.1 404"))
        assertTrue(browserReturns(answer).startsWith("HTTP/1.1 200"))
        until { step is McpSignInStep.Ended }
        endsWith(McpSignInProblem.ISSUER_MISSING, tellsServer = true)
        assertTrue(fake.calls("mcp.signInFinish").isEmpty())
        waitsForTheBrowser(server)
        browserReturns("$answer&iss=https://login.example.com")
        until { step == null }
        assertEquals(1, fake.calls("mcp.signInFinish").size)
    }

    @Test
    fun anAnswerWithoutAnIssuerThatWasNotAnnouncedIsUsed() = runTest {
        val server = prepared()
        servers.signInPage = { servers.signIn(it, issuerExpected = false) }
        waitsForTheBrowser(server)
        browserReturns("code=abc&state=${servers.state}")
        until { step == null }
        assertEquals(1, fake.calls("mcp.signInFinish").size)
    }

    @Test
    fun aPageThatIsNotSafeIsNeverOffered() = runTest {
        val server = prepared()
        servers.signInPage = { servers.signIn("http://127.0.0.1:1/mcp/callback") }
        signIn.start(server)
        endsWith(McpSignInProblem.UNSAFE, tellsServer = true)
    }

    @Test
    fun aClientSecretIsSentOnlyAfterThePersonConfirmed() = runTest {
        val server = prepared()
        servers.signInPage = { servers.signIn(it, confirm = true) }
        signIn.start(server)
        testScheduler.runCurrent()
        assertEquals(
            McpSignInStep.Confirming(
                "https://login.example.com",
                "https://login.example.com/token",
            ),
            step,
        )
        assertNull(signIn.takePage())
        assertTrue(browserReturns("code=abc&state=${servers.state}").startsWith("HTTP/1.1 404"))
        signIn.confirm()
        testScheduler.runCurrent()
        assertEquals(McpSignInStep.Waiting(opened = false), step)
        assertNotNull(signIn.takePage())
    }

    @Test
    fun whatTheServerSaysIsToldApart() = runTest {
        val server = prepared()
        val problems =
            mapOf(
                ("unsupported" to "Use an HTTPS MCP server.") to McpSignInProblem.NOT_FOUND,
                ("unsupported" to "Add its client id.") to McpSignInProblem.NEEDS_CLIENT,
                ("unknown_method" to "") to McpSignInProblem.TOO_OLD,
                ("not_found" to "") to McpSignInProblem.GONE,
                ("conflict" to "") to McpSignInProblem.BUSY,
                ("limit_reached" to "") to McpSignInProblem.TOO_MANY,
                ("timed_out" to "") to McpSignInProblem.EXPIRED,
                ("internal" to "") to McpSignInProblem.FAILED,
            )
        for ((error, problem) in problems) {
            fake.failNext("mcp.signInStart", error.first, error.second)
            signIn.start(server, asked = false)
            endsWith(problem, tellsServer = false)
            assertEquals(false, signIn.state.value?.asked)
        }
    }

    @Test
    fun aCodeThatTheServerRefusesEndsIt() = runTest {
        waitsForTheBrowser(prepared())
        fake.failNext("mcp.signInFinish", "authentication_failed", "abc is wrong")
        browserReturns("code=abc&state=${servers.state}")
        until { step is McpSignInStep.Ended }
        endsWith(McpSignInProblem.REFUSED, tellsServer = false)
    }
}
