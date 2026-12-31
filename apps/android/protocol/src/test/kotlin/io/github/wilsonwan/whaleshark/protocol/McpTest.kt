package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private fun JsonObject.texts(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }

private fun JsonObject.values(key: String) = obj(key).mapValues { it.value.jsonPrimitive.content }

/** The transport of a call in the examples. */
internal fun exampleTransport(raw: JsonObject) =
    if (raw.str("kind") == "command")
        McpTransport.Program(
            raw.str("command"),
            raw.texts("args"),
            raw.values("env"),
            raw.texts("secretEnv").map { McpSecret(it, false) },
            raw["startWithSession"]?.jsonPrimitive?.booleanOrNull,
        )
    else
        McpTransport.Remote(
            raw.str("url"),
            raw.values("headers"),
            raw.str("auth") == "oauth",
            raw["clientId"]?.jsonPrimitive?.content,
            null,
            raw.texts("secretHeaders").map { McpSecret(it, false) },
        )

class McpTest {
    private fun call(name: String, p: JsonObject): SessionCall<*> =
        when (name) {
            "mcp.app" -> mcpApp(p.str("session"), p.str("app"))
            "mcp.add" ->
                addMcpServer(
                    McpDefinition(
                        p.str("name"),
                        p.flag("enabled"),
                        exampleTransport(p.obj("transport")),
                    )
                )
            "mcp.update" ->
                updateMcpServer(
                    p.str("id"),
                    p["name"]?.jsonPrimitive?.content,
                    p["enabled"]?.jsonPrimitive?.booleanOrNull,
                    p["transport"]?.jsonObject?.let(::exampleTransport),
                )
            "mcp.remove" -> removeMcpServer(p.str("id"))
            "mcp.setSecret" ->
                setMcpSecret(
                    p.str("id"),
                    when (p.str("kind")) {
                        "env" -> McpKey.Variable(p.str("name"))
                        "header" -> McpKey.Header(p.str("name"))
                        else -> McpKey.ClientSecret
                    },
                    p.getValue("value").jsonPrimitive.contentOrNull,
                )
            "mcp.setSwitch" ->
                setMcpSwitch(
                    p.str("server"),
                    McpScope.entries.single { it.wire == p.str("scope") },
                    p.str("id"),
                    p.getValue("on").jsonPrimitive.booleanOrNull,
                )
            "mcp.scanImports" -> scanMcpImports()
            "mcp.importServers" -> importMcpServers(p.texts("found").toSet())
            "mcp.repoFiles" -> mcpRepositoryFiles(p.str("project"))
            "mcp.signInStart" -> startMcpSignIn(p.str("server"), p.str("redirect"))
            "mcp.signInFinish" -> finishMcpSignIn(p.str("server"), p.str("code"), p.str("state"))
            "mcp.signInCancel" -> cancelMcpSignIn(p.str("server"))
            else -> signOutOfMcp(p.str("server"))
        }

    @Test
    fun callsAreTheExportedOnes() {
        for (method in McpMethods.all) {
            val examples = ExportedExamples.table("methods").obj(method.name).objects("params")
            for (raw in examples) {
                val call = call(method.name, raw)
                assertEquals(method, call.method)
                assertEquals(raw, call.params)
            }
        }
    }

    @Test
    fun resultsAreReadAndLaterFieldsAreLeftOut() {
        fun <T> results(method: SessionMethod<T>) =
            ExportedExamples.table("methods").obj(method.name).objects("result").map {
                method.result(it.with("later", "field"))
            }
        val (notes, docs) = results(McpMethods.add).map { it.transport }
        assertTrue(notes is McpTransport.Program)
        assertEquals(
            listOf(McpSecret("Authorization", false)),
            (docs as McpTransport.Remote).secrets,
        )
        assertEquals(McpStatus.NEEDS_SECRET, results(McpMethods.add)[1].status)
        assertTrue(results(McpMethods.update).single().enabled)
        val (offered, unreadable) = results(McpMethods.scan).map { it.single() }
        assertEquals("a1", (offered as McpFound.Server).id)
        assertEquals("Cannot read this file.", (unreadable as McpFound.Unreadable).reason)
        val (imported, refused) = results(McpMethods.import).single()
        assertNull(imported.error)
        assertEquals("a1", imported.id)
        assertEquals(McpImported("a2", null, "conflict"), refused)
        val (read, invalid) = results(McpMethods.repositoryFiles).map { it.single() }
        assertEquals(1, read.servers?.size)
        assertEquals(McpRepositoryFile(".mcp.json", null, "Invalid MCP file."), invalid)
        val page = results(McpMethods.startSignIn).single()
        assertEquals("https://issuer.example", page.issuer)
        assertEquals("https://issuer.example/token", page.tokenEndpoint)
        assertTrue(page.confirmClientSecret)
        assertTrue(page.issuerExpected)
        for (method in
            listOf(
                McpMethods.remove,
                McpMethods.setSecret,
                McpMethods.setSwitch,
                McpMethods.finishSignIn,
                McpMethods.cancelSignIn,
                McpMethods.signOut,
            )) assertEquals(listOf(Unit), results(method))
    }

    @Test
    fun onlyProgramsCarryStartupInCallsGuardsRepliesAndTheDirectory() {
        val program = McpTransport.Program("watch")
        val original = McpDefinition("watch", false, program)
        assertFalse("startWithSession" in addMcpServer(original).params.obj("transport"))
        val remote = original.copy(transport = McpTransport.Remote("https://example.com/"))
        assertFalse("startWithSession" in addMcpServer(remote).params.obj("transport"))
        val example =
            ExportedExamples.table("methods").obj("mcp.add").objects("result").first().obj("server")
        val old = readMcpServer(Fields(example, "server")).transport as McpTransport.Program
        assertNull(old.startWithSession)
        for (on in listOf(true, false)) {
            val next = program.copy(startWithSession = on)
            val added = addMcpServer(original.copy(transport = next)).params
            assertEquals(on, added.obj("transport").flag("startWithSession"))
            val shared = HubMcp.add(original.copy(transport = next), null, "phone").params
            assertFalse("startWithSession" in shared.obj("transport"))
            val changed =
                updateMcpServer(
                        "a",
                        transport = next,
                        original = original.copy(transport = program.copy(startWithSession = !on)),
                    )
                    .params
            assertEquals(on, changed.obj("transport").flag("startWithSession"))
            val guard = changed.obj("ifUnchanged").obj("transport")
            assertEquals(!on, guard.flag("startWithSession"))
            val transport = example.obj("transport").with("startWithSession", JsonPrimitive(on))
            val server = example.with("transport", transport)
            val saved = McpMethods.update.result(buildJsonObject { put("server", server) })
            assertEquals(old.copy(startWithSession = on), saved.transport)
            val data = buildJsonObject {
                put("servers", JsonArray(listOf(server)))
                put("switches", JsonArray(emptyList()))
            }
            assertEquals(saved, readMcp(Fields(data, "data")).servers.single())
        }
    }

    @Test
    fun switchesOfAScopeThisVersionDoesNotKnowAreLeftOut() {
        val data = buildJsonObject {
            put("servers", JsonArray(emptyList()))
            put(
                "switches",
                JsonArray(
                    listOf("agent", "project", "later").map {
                        buildJsonObject {
                            put("server", "m")
                            put("scope", it)
                            put("id", "x")
                            put("on", false)
                        }
                    }
                ),
            )
        }
        assertEquals(
            listOf(
                McpSwitch("m", McpScope.AGENT, "x", false),
                McpSwitch("m", McpScope.PROJECT, "x", false),
            ),
            readMcp(Fields(data, "data")).switches,
        )
    }

    @Test
    fun namesAndAddressesFollowTheRulesOfTheComputer() {
        for (name in listOf("docs", "a", "a-b_2", "a".repeat(32))) assertTrue(
            name,
            validMcpName(name),
        )
        for (name in listOf("", "Docs", "2docs", "a b", "whaleshark", "a".repeat(33))) assertFalse(
            name,
            validMcpName(name),
        )
        for (address in
            listOf(
                "https://example.com",
                "HTTPS://example.com:8443/mcp?a=b",
                "http://localhost:3000/mcp",
                "http://127.0.0.1/mcp",
                "http://[::1]:8080",
            )) assertTrue(address, validMcpAddress(address))
        for (address in
            listOf(
                "",
                "example.com",
                "http://example.com/mcp",
                "http://127.0.0.1.example.com/",
                "http://localhost.example.com/",
                "https://name:word@example.com/",
                "https://exa mple.com/",
                "ftp://example.com/",
                "https://",
                "https://example.com/" + "a".repeat(2048),
            )) assertFalse(address, validMcpAddress(address))
        val commands = listOf("npx", "/usr/bin/tool", "a tool", "C:\\tool", "d:/tool")
        for (command in commands) assertTrue(command, validMcpCommand(command))
        val invalid = listOf("", "bin/tool", "./tool", ".", "..", "a\nb", "\\\\server\\share\\tool")
        for (command in invalid) assertFalse(command, validMcpCommand(command))
        assertTrue(validPlainValue(""))
        assertTrue(validPlainValue("a\tb"))
        assertFalse(validPlainValue("a\nb"))
        assertTrue(validPlainValue("🐋".repeat(4096)))
        assertFalse(validPlainValue("a".repeat(4097)))
        assertTrue(validMcpClientId("é".repeat(512)))
        assertFalse(validMcpClientId("é".repeat(513)))
        assertFalse(validHeaderName("X Key"))
    }

    @Test
    fun onlyLocalDrivesCanUseTheLongPrefixInNewCommands() {
        for (command in listOf("C:\\..\\..", "\\\\?\\C:\\.hidden\\tool", "\\\\?\\d:/tool")) {
            assertTrue(command, validMcpCommand(command))
        }
        for (command in
            listOf(
                "\\\\?\\C:\\..\\UNC\\server\\share",
                "\\\\?\\C:/code/.",
                "\\\\?/C:\\code",
                "\\\\.\\UNC\\server\\share\\x.exe",
                "\\\\?\\GLOBALROOT\\Device\\Mup\\server\\share\\x.exe",
                "\\\\server\\\\share\\x.exe",
                "\\\\s/h/x",
                "\\\\server",
            )) {
            assertFalse(command, validMcpCommand(command))
            val program = McpTransport.Program(command)
            val next = McpDefinition("notes", false, program)
            val error = assertThrows(IllegalArgumentException::class.java) { addMcpServer(next) }
            assertEquals("Windows network paths are not supported", error.message)
            assertThrows(IllegalArgumentException::class.java) {
                updateMcpServer("a", transport = program)
            }
            assertThrows(IllegalArgumentException::class.java) { HubMcp.add(next, null, "phone") }
        }
    }

    @Test
    fun aStoredCommandCanStillBeComparedWhenEditingOrMoving() {
        val command = "\\\\server\\share\\tool"
        val saved = McpDefinition("notes", true, McpTransport.Program(command))
        val fixed = McpTransport.Program("tool")
        val update = updateMcpServer("a", transport = fixed, original = saved)
        val move = HubMcp.move("a", "b", saved)
        for (params in listOf(update.params, move.params)) {
            assertEquals(command, params.obj("ifUnchanged").obj("transport").str("command"))
        }
    }

    @Test
    fun definitionsTheComputerWouldRefuseAreNotSent() {
        val key = McpSecret("Token", false)
        for (transport in
            listOf(
                McpTransport.Remote("http://example.com"),
                McpTransport.Remote("https://a.example", mapOf("Authorization" to "x")),
                McpTransport.Remote(
                    "https://a.example",
                    mapOf("TOKEN" to "x"),
                    false,
                    null,
                    null,
                    listOf(key),
                ),
                McpTransport.Program("npx", List(65) { "a" }),
                McpTransport.Program("npx", env = mapOf("Token" to "x"), secretEnv = listOf(key)),
                McpTransport.Program("npx", env = mapOf("1" to "x")),
            )) assertThrows(IllegalArgumentException::class.java) {
            addMcpServer(McpDefinition("a", true, transport))
        }
        assertThrows(IllegalArgumentException::class.java) { updateMcpServer("a") }
        for (redirect in
            listOf(
                "http://127.0.0.1:0/mcp/callback",
                "http://127.0.0.1:65536/mcp/callback",
                "http://localhost:80/mcp/callback",
                "http://127.0.0.1:80/mcp/callback?a",
            )) assertThrows(IllegalArgumentException::class.java) { startMcpSignIn("a", redirect) }
        val state = "s".repeat(43)
        assertThrows(IllegalArgumentException::class.java) { finishMcpSignIn("a", "", state) }
        assertThrows(IllegalArgumentException::class.java) { finishMcpSignIn("a", "c", "short") }
    }

    @Test
    fun aKeyOrACodeIsNeverInTheTextOfARequestOrOfARefusal() = runTest {
        val server = FakeServer().apply { accept() }
        val calls =
            listOf(
                setMcpSecret("a", McpKey.Header("Token"), "hidden"),
                finishMcpSignIn("a", "hidden", "s".repeat(43)),
            )
        calls.forEachIndexed { index, call ->
            assertFalse("hidden" in Request(1, call.method.name, call.params).toString())
            val reply =
                async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { server.connection.call(call.method.name, call.params) }
                }
            server.send(
                """{"type":"reply","id":$index,"error":{"code":"unsupported","message":"No hidden here."}}"""
            )
            val failure = reply.await().exceptionOrNull() as CallException
            val error = (failure.failure as CallFailure.Server).error
            assertEquals("unsupported", error.code)
            assertFalse("hidden" in "$failure $error")
        }
    }

    @Test
    fun aKeyIsDeletedWithNull() =
        assertEquals(
            JsonNull,
            setMcpSecret("a", McpKey.ClientSecret, null).params.getValue("value"),
        )

    @Test
    fun agentsSayWhetherTheyCanUseServers() {
        val examples = ExportedExamples.table("methods").obj("agents.list").objects("result")
        val read = examples.flatMap(SessionMethods.agents::result)
        assertTrue(read.any { it.mcpServers == true })
        assertTrue(read.any { it.mcpServers == false })
    }
}
