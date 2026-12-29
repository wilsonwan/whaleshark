package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.McpDefinition
import io.github.wilsonwan.whaleshark.protocol.McpKey
import io.github.wilsonwan.whaleshark.protocol.McpScope
import io.github.wilsonwan.whaleshark.protocol.McpSecret
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpTransport
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMcp
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.calls
import io.github.wilsonwan.whaleshark.sessions.success
import io.github.wilsonwan.whaleshark.sessions.testActions
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class McpServersTest {
    private val scripted = ScriptedMcp()
    private lateinit var fake: FakeMachine
    private lateinit var servers: McpServers

    private val docs =
        McpDefinition("docs", true, McpTransport.Remote("https://docs.example.com/mcp"))

    private suspend fun TestScope.prepared(features: List<String> = emptyList()) {
        fake = FakeMachine(backgroundScope).apply { mcpServers(scripted) }
        fake.features = features
        fake.connect()
        servers = McpServers(fake, testActions(fake))
    }

    private val source
        get() = fake.state.value as Connected

    private fun TestScope.list() =
        testScheduler.runCurrent().let { checkNotNull(fake.directory.snapshot.value.mcp()) }

    private fun TestScope.one(name: String) = list().servers.single { it.name == name }

    private fun SessionResult<*>.failure() = (this as SessionResult.Failure).message

    /** Runs [change] on a server that does it, while its reply is lost with the connection. */
    private suspend fun <T> TestScope.replyLost(
        method: String,
        change: suspend () -> SessionResult<T>,
    ): SessionResult<T> {
        fake.hold(method)
        fake.holdDirectory = true
        val result = async { change() }
        testScheduler.runCurrent()
        assertEquals(1, fake.calls(method).size)
        return again(result)
    }

    private suspend fun <T> TestScope.neverArrived(
        change: suspend () -> SessionResult<T>
    ): SessionResult<T> {
        val result = async { change() }
        while (fake.calls.none { it.method.startsWith("mcp.") }) kotlinx.coroutines.yield()
        return again(result)
    }

    private suspend fun <T> TestScope.again(result: Deferred<SessionResult<T>>): SessionResult<T> {
        fake.drop()
        testScheduler.runCurrent()
        assertFalse(result.isCompleted)
        fake.holdDirectory = false
        fake.connect()
        return result.await()
    }

    @Test
    fun olderServersGetNeitherTheStartupChoiceNorItsGuard() = runTest {
        prepared(listOf("mcp-edits"))
        val command = McpTransport.Program("watch", startWithSession = true)
        val saved = servers.add(source, docs.copy(transport = command)).success()
        assertEquals(command.copy(startWithSession = null), saved.transport)
        val edited = command.copy(command = "follow")
        servers.replace(source, saved, docs.copy(transport = edited)).success()
        val params = fake.calls("mcp.update").single()
        assertFalse("startWithSession" in params.getValue("transport").jsonObject)
        assertFalse("startWithSession" in params.getValue("ifUnchanged").toString())
    }

    @Test
    fun aStartupEditCannotOverwriteOtherCommandChanges() = runTest {
        prepared(listOf("mcp-edits", "mcp-command-startup"))
        val command = McpTransport.Program("watch")
        val before = docs.copy(transport = command)
        val saved = servers.add(source, before).success()
        val changed = before.copy(transport = command.copy(args = listOf("files")))
        servers.replace(source, saved, changed).success()
        val guard = fake.calls("mcp.update").single().getValue("ifUnchanged").jsonObject
        assertEquals(
            JsonPrimitive(false),
            guard.getValue("transport").jsonObject["startWithSession"],
        )
        val on = before.copy(transport = command.copy(startWithSession = true))
        val reply = servers.replace(source, saved, on)
        assertEquals("This server changed elsewhere. Open it again.", reply.failure())
        assertEquals(changed.transport, one("docs").transport)
        assertEquals(1, fake.calls("mcp.update").size)
    }

    @Test
    fun aRenameChecksTheOriginalNameOnSupportingServers() = runTest {
        prepared(listOf("mcp-edits"))
        val first = servers.add(source, docs).success()
        servers.replace(source, first, docs.copy(name = "papers")).success()
        val params = fake.calls("mcp.update").single()
        assertEquals("""{"name":"docs"}""", params["ifUnchanged"].toString())
    }

    @Test
    fun aRenameKeepsChangesToOtherFields() = runTest {
        prepared()
        val first = servers.add(source, docs).success()
        val program = McpTransport.Program("npx")
        servers.replace(source, first, docs.copy(enabled = false, transport = program)).success()
        val renamed = servers.replace(source, first, docs.copy(name = "papers")).success()
        assertFalse(renamed.enabled)
        assertEquals(program, renamed.transport)
    }

    @Test
    fun aSecondRenameNeedsAFreshDraft() = runTest {
        prepared()
        val first = servers.add(source, docs).success()
        servers.replace(source, first, docs.copy(name = "papers")).success()
        assertTrue(
            servers.replace(source, first, docs.copy(name = "books")) is SessionResult.Failure
        )
        assertEquals("papers", list().servers.single().name)
    }

    @Test
    fun changesAreInTheListWhenTheyAreDone() = runTest {
        prepared()
        val added = servers.add(source, docs).success()
        assertEquals("docs", added.name)
        assertEquals(listOf(added), list().servers)
        servers.enable(source, added, false).success()
        assertFalse(one("docs").enabled)
        val key =
            McpTransport.Remote(
                "https://docs.example.com/mcp",
                secretHeaders = listOf(McpSecret("Token", false)),
            )
        val changed =
            servers.replace(source, one("docs"), McpDefinition("papers", true, key)).success()
        assertEquals(McpNeed.Key(McpKey.Header("Token")), changed.need)
        servers.setKey(source, changed, McpKey.Header("Token"), "hidden").success()
        assertNull(one("papers").need)
        servers.setKey(source, one("papers"), McpKey.Header("Token"), null).success()
        assertEquals(McpNeed.Key(McpKey.Header("Token")), one("papers").need)
        servers.choose(source, changed.id, McpScope.AGENT, "fake", true).success()
        assertEquals(true, list().choice(changed.id, McpScope.AGENT, "fake"))
        assertNull(list().choice(changed.id, McpScope.PROJECT, "fake"))
        servers.choose(source, changed.id, McpScope.AGENT, "fake", null).success()
        assertTrue(list().choices(changed.id).isEmpty())
        servers.remove(source, changed).success()
        assertTrue(list().servers.isEmpty())
        servers.remove(source, changed).success()
    }

    @Test
    fun aChangeWhoseReplyWasLostIsFoundInTheList() = runTest {
        prepared()
        val added = replyLost("mcp.add") { servers.add(source, docs) }.success()
        assertEquals(added, one("docs"))
        replyLost("mcp.update") { servers.enable(source, added, false) }.success()
        assertFalse(one("docs").enabled)
        replyLost("mcp.setSwitch") {
                servers.choose(source, added.id, McpScope.PROJECT, "p", false)
            }
            .success()
        replyLost("mcp.remove") { servers.remove(source, added) }.success()
    }

    @Test
    fun aLostEditReplyMatchesTheNormalisedAddress() =
        lostAddressReply("https://example.org", "https://example.org/")

    @Test
    fun aLostEditReplyMatchesTheEncodedPath() =
        lostAddressReply("https://example.org/café", "https://example.org/caf%C3%A9")

    @Test
    fun aLostEditReplyMatchesTheEncodedQuery() =
        lostAddressReply("https://example.org?team=O'Neil", "https://example.org/?team=O%27Neil")

    @Test
    fun encodingKeepsPathAndQuerySeparatorsDistinct() {
        fun remote(target: String) = McpTransport.Remote("https://example.org/$target")
        val saved = remote("a%2Fb?q=%C3%A9%26x")
        assertTrue(remote("{x}?q=`#`").sameSettings(remote("%7Bx%7D?q=`#%60")))
        assertFalse(remote("a'b").sameSettings(remote("a%27b")))
        assertFalse(remote("a#?b'").sameSettings(remote("a#?b%27")))
        assertTrue(saved.sameSettings(remote("a%2Fb?q=é%26x")))
        assertFalse(saved.sameSettings(remote("a/b?q=é%26x")))
        assertFalse(saved.sameSettings(remote("a%2Fb?q=é&x")))
    }

    private fun lostAddressReply(entered: String, listed: String) = runTest {
        scripted.has("docs")
        prepared()
        val first = one("docs")
        val edit = docs.copy(transport = McpTransport.Remote(entered))
        fake.hold("mcp.update")
        fake.holdDirectory = true
        val result = async { servers.replace(source, first, edit) }
        testScheduler.runCurrent()
        val saved = ScriptedMcp()
        saved.has("docs", ScriptedMcp.remote(listed))
        fake.change(saved.entity())
        assertEquals(again(result).success(), one("docs"))
        assertEquals(1, fake.calls("mcp.update").size)
    }

    @Test
    fun anEquivalentAddressSkipsOnlyAnOtherwiseIdenticalEdit() = runTest {
        scripted.has("docs", ScriptedMcp.remote("https://example.org/?a=1"))
        prepared()
        val first = one("docs")
        val address = McpTransport.Remote("https://EXAMPLE.org:443?a=1")
        servers.replace(source, first, docs.copy(transport = address)).success()
        assertTrue(fake.calls("mcp.update").isEmpty())
        val changed = address.copy(headers = mapOf("X-Mode" to "short"))
        servers.replace(source, first, docs.copy(transport = changed)).success()
        assertEquals(1, fake.calls("mcp.update").size)
    }

    @Test
    fun aChangeThatNeverArrivedIsSaidToBeUndone() = runTest {
        prepared()
        assertEquals(
            "The connection was lost before the change was made. Try again.",
            neverArrived { servers.add(source, docs) }.failure(),
        )
        assertTrue(list().servers.isEmpty())
    }

    @Test
    fun withoutAReplyOnAConnectionThatStaysTheListDecidesToo() = runTest {
        prepared()
        fake.hold("mcp.add")
        assertEquals("docs", servers.add(source, docs).success().name)
        fake.hold("mcp.update")
        fake.holdDirectory = true
        assertEquals(
            "The change was not made. Try again.",
            servers.enable(source, one("docs"), false).failure(),
        )
    }

    @Test
    fun aKeyThatIsReplacedCannotBeSeenInTheList() = runTest {
        scripted.has("docs", ScriptedMcp.remote(keys = listOf("Token")))
        prepared()
        val key = McpKey.Header("Token")
        replyLost("mcp.setSecret") { servers.setKey(source, one("docs"), key, "hidden") }.success()
        fake.hold("mcp.setSecret")
        assertEquals(
            "It is not certain that the key was saved. Enter it once more.",
            servers.setKey(source, one("docs"), key, "hidden").failure(),
        )
    }

    @Test
    fun refusalsSayWhatToDo() = runTest {
        scripted.has("docs")
        prepared()
        assertTrue("Choose a different one" in servers.add(source, docs).failure())
        fake.failNext("mcp.add", "limit_reached", "")
        assertTrue("Remove one" in servers.add(source, docs).failure())
        fake.failNext("mcp.add", "unknown_method", "")
        assertEquals(TOO_OLD_FOR_MCP, servers.add(source, docs).failure())
        fake.failNext("mcp.update", "not_found", "")
        assertTrue("no longer there" in servers.enable(source, one("docs"), false).failure())
        fake.failNext("mcp.setSwitch", "limit_reached", "")
        assertTrue(
            "As usual" in servers.choose(source, "m0", McpScope.AGENT, "fake", true).failure()
        )
        fake.failNext("mcp.setSecret", "invalid_params", "hidden")
        val refused = servers.setKey(source, one("docs"), McpKey.Header("Token"), "hidden")
        assertFalse("hidden" in refused.failure())
    }

    @Test
    fun aKeyIsNotInWhatTheMachineRecords() = runTest {
        scripted.has("docs", ScriptedMcp.remote(keys = listOf("Token")))
        prepared()
        var key: String? = null
        fake.inspectSecret = { key = (it as JsonPrimitive).content }
        servers.setKey(source, one("docs"), McpKey.Header("Token"), "hidden").success()
        assertEquals("hidden", key)
        assertFalse(fake.calls.any { "hidden" in "$it" })
    }

    @Test
    fun anOptionalClientSecretIsNoNeed() = runTest {
        scripted.has("docs", ScriptedMcp.remote(signIn = true, clientId = "phone"))
        prepared()
        val server: McpServer = one("docs")
        assertEquals(listOf(McpKeySlot(McpKey.ClientSecret, false)), server.transport.keys())
        assertEquals(McpNeed.SignIn, server.need)
    }

    @Test
    fun importsAreReadAndCopied() = runTest {
        scripted.has("docs")
        scripted.found =
            listOf("docs", "notes").mapIndexed { index, name ->
                io.github.wilsonwan.whaleshark.sessions.ScriptedMcp.offer(
                        name,
                        ScriptedMcp.program(keys = listOf("TOKEN")),
                    )
                    .let {
                        kotlinx.serialization.json.JsonObject(
                            it +
                                mapOf(
                                    "id" to JsonPrimitive("f$index"),
                                    "agent" to JsonPrimitive("fake"),
                                    "file" to JsonPrimitive("~/.fake.json"),
                                )
                        )
                    }
            }
        prepared()
        assertEquals(2, servers.scan(source).success().size)
        val imported = servers.import(source, setOf("f0", "f1", "f2")).success()
        assertEquals(listOf("conflict", null, "not_found"), imported.map { it.error })
        assertFalse(one("notes").enabled)
        assertNull(one("notes").need)
    }
}
