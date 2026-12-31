package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.protocol.McpDefinition
import io.github.wilsonwan.whaleshark.protocol.McpKey
import io.github.wilsonwan.whaleshark.protocol.McpOffer
import io.github.wilsonwan.whaleshark.protocol.McpSecret
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpStatus
import io.github.wilsonwan.whaleshark.protocol.McpTransport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class McpDraftTest {
    private val docs = McpDraft(name = "docs", address = "https://docs.example.com/mcp")

    private fun server(transport: McpTransport) =
        McpServer("a", "docs", true, McpStatus.OK, transport)

    @Test
    fun aNameAndAnAddressAreEnough() {
        assertTrue(docs.problems().none)
        assertEquals(
            McpDefinition(
                "docs",
                true,
                McpTransport.Remote("https://docs.example.com/mcp", signIn = true),
            ),
            docs.copy(name = " docs ", address = " ${docs.address} ").definition(),
        )
        val local = docs.copy(address = "http://localhost:3000/mcp")
        assertTrue(local.problems().none)
        assertEquals(false, (local.definition().transport as McpTransport.Remote).signIn)
    }

    @Test
    fun aKeyGoesInTheUsualHeaderUnlessOneIsNamed() {
        fun keys(draft: McpDraft) = draft.definition().transport.secrets
        val key = docs.entering(McpAccess.KEY)
        assertEquals(listOf(McpSecret("Authorization", false)), keys(key))
        assertEquals(
            listOf(McpSecret("X-Key", false)),
            keys(key.copy(fields = listOf(McpField("X-Key", secret = true)))),
        )
        val saved = server(key.definition().transport).draft()
        assertEquals(McpAccess.KEY, saved.access)
        assertEquals(key.definition(), saved.definition())
        assertTrue(keys(saved.entering(McpAccess.SIGN_IN)).isEmpty())
        assertTrue(keys(saved.entering(McpAccess.OPEN)).isEmpty())
    }

    @Test
    fun aProgramHasOneArgumentOnEachLine() {
        val draft =
            McpDraft(
                name = "notes",
                program = true,
                command = "npx",
                arguments = "-y\n\nnotes server\n",
                fields =
                    listOf(
                        McpField("FOLDER", "/tmp"),
                        McpField(),
                        McpField("TOKEN", secret = true),
                    ),
            )
        assertTrue(draft.problems().none)
        val transport = draft.definition().transport as McpTransport.Program
        assertEquals(listOf("-y", "notes server"), transport.args)
        assertEquals(mapOf("FOLDER" to "/tmp"), transport.env)
        assertEquals(listOf(McpSecret("TOKEN", false)), transport.secretEnv)
        assertEquals(
            draft.definition(),
            server(transport).draft().copy(name = "notes").definition(),
        )
    }

    @Test
    fun missingAndOffAreTheSameProgramAndStartupDoesNotChangeAccess() {
        val command = McpTransport.Program("watch")
        val draft = server(command).draft()
        assertTrue(command.sameSettings(command.copy(startWithSession = false)))
        val on = draft.copy(enabled = false, startWithSession = true).definition()
        assertEquals(false, on.enabled)
        assertEquals(command.copy(startWithSession = true), on.transport)
        assertEquals(true, server(on.transport).draft().startWithSession)
        assertEquals(false, command.sameSettings(on.transport))
    }

    @Test
    fun networkCommandsAreRefusedInTheForm() {
        val draft = McpDraft(name = "notes", program = true, command = "\\\\s\\share\\tool")
        assertEquals(
            "Windows network paths are not supported",
            draft.problems().inputs[McpInput.COMMAND],
        )
        assertTrue(draft.copy(command = "D:/Tools/notes.exe").problems().none)
    }

    @Test
    fun problemsNameTheirInput() {
        fun wrong(draft: McpDraft) = draft.problems().inputs.keys
        assertEquals(setOf(McpInput.NAME, McpInput.ADDRESS), wrong(McpDraft()))
        assertEquals(setOf(McpInput.NAME), wrong(docs.copy(name = "Docs")))
        assertEquals(setOf(McpInput.NAME), docs.problems(others = setOf("docs")).inputs.keys)
        assertEquals(setOf(McpInput.ADDRESS), wrong(docs.copy(address = "http://a.example")))
        assertEquals(setOf(McpInput.CLIENT_ID), wrong(docs.copy(clientId = "a".repeat(1025))))
        val program = McpDraft(name = "a", program = true, command = "./a")
        assertEquals(setOf(McpInput.COMMAND), wrong(program))
        assertEquals(
            setOf(McpInput.ARGUMENTS),
            wrong(program.copy(command = "a", arguments = "a\n".repeat(65))),
        )
        assertEquals(
            setOf(McpInput.FIELDS),
            wrong(program.copy(command = "a", fields = List(65) { McpField("A$it") })),
        )
    }

    @Test
    fun problemsOfAFieldAreAtItsPlace() {
        fun wrong(vararg fields: McpField, access: McpAccess = McpAccess.KEY) =
            docs.copy(access = access, fields = fields.toList()).problems().fields.keys
        assertEquals(emptySet<Int>(), wrong(McpField("A", "b"), McpField()))
        assertEquals(setOf(0, 1), wrong(McpField("X-A", "b"), McpField("x-a", secret = true)))
        assertEquals(setOf(1), wrong(McpField(), McpField("a b", "c")))
        assertEquals(setOf(0), wrong(McpField("", "value")))
        assertEquals(setOf(0), wrong(McpField("Authorization", "value")))
        assertEquals(setOf(0), wrong(McpField("A", "a\nb")))
        val key = McpField("authorization", secret = true)
        assertEquals(emptySet<Int>(), wrong(key))
        assertEquals(setOf(0), wrong(key, access = McpAccess.SIGN_IN))
    }

    @Test
    fun savedKeysStayAtTheirAddress() {
        fun wrong(address: String, set: Boolean = true): Boolean {
            val old =
                McpTransport.Remote(
                    "https://docs.example.com/mcp",
                    secretHeaders = listOf(McpSecret("Token", set)),
                )
            val draft = server(old).draft().copy(address = address)
            return McpInput.ADDRESS in draft.problems(server(old)).inputs
        }
        assertEquals(false, wrong("https://docs.example.com:443/other"))
        assertEquals(true, wrong("https://other.example.com/mcp"))
        assertEquals(true, wrong("https://docs.example.com:444/mcp"))
        assertEquals(false, wrong("https://other.example.com/mcp", set = false))
    }

    @Test
    fun valuesOfAProjectsFileBecomeKeysToEnter() {
        val offer =
            McpOffer(
                "docs",
                McpTransport.Remote("https://docs.example.com/mcp", mapOf("X-Key" to "hidden")),
            )
        val draft = offer.draft()
        assertEquals(McpAccess.KEY, draft.access)
        assertEquals(listOf(McpField("X-Key", secret = true)), draft.fields)
        assertEquals(
            McpAccess.OPEN,
            McpOffer("a", McpTransport.Remote("https://a.example")).draft().access,
        )
    }

    @Test
    fun aKeyThatCannotWorkIsNotTaken() {
        val header = McpKey.Header("Authorization")
        assertNull(keyProblem(header, "Bearer abcd"))
        assertNull(keyProblem(header, ""))
        for (value in listOf("abc", " abcd", "abcd ", "abcdé", "ab\ncd")) assertNotNull(
            value,
            keyProblem(header, value),
        )
        assertNull(keyProblem(McpKey.Variable("A"), "abcdé"))
        assertNull(keyProblem(McpKey.ClientSecret, "abc"))
        assertNotNull(keyProblem(McpKey.ClientSecret, "a".repeat(16 * 1024 + 1)))
    }

    @Test
    fun theHostIsWhatTheListShows() {
        assertEquals("docs.example.com", mcpHost("https://docs.example.com/mcp"))
        assertEquals("localhost:3000", mcpHost("http://localhost:3000/mcp"))
        assertEquals("[::1]", mcpHost("http://[::1]/"))
    }
}
