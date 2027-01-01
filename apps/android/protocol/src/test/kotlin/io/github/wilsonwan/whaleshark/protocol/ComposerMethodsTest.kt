package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ComposerMethodsTest {
    @Test
    fun foldersAndShortSideChatTitlesDecodeWithTheOldFileResultStillValid() {
        val target = FileTarget.Project("shop")
        assertFalse("folders" in findFiles(target, "").params)
        assertEquals(JsonPrimitive(true), findFiles(target, "", folders = true).params["folders"])
        val plain = files("shop/list")
        assertTrue(SessionMethods.findFiles.result(plain).folders.isEmpty())
        val result = plain.with("folders", JsonArray(listOf(JsonPrimitive("shop"))))
        assertEquals(listOf("shop"), SessionMethods.findFiles.result(result).folders)
        val chats = buildJsonObject {
            putJsonArray("chats") {
                addJsonObject {
                    put("id", "chat")
                    put("session", "parent")
                    put("title", "Shop plans")
                }
            }
        }
        val find = SideChats.find("shop")
        assertEquals("shop", find.params.str("query"))
        assertEquals(listOf(FoundChat("chat", "parent", "Shop plans")), find.method.result(chats))
        assertThrows(IllegalArgumentException::class.java) { SideChats.find("x".repeat(201)) }
    }

    private val row = buildJsonObject {
        put("name", "🐋")
        put("hint", JsonNull)
        put("description", JsonNull)
        put("future", true)
    }

    private fun commands(command: JsonObject, count: Int = 1) = buildJsonObject {
        put("commands", JsonArray(List(count) { command }))
        put("known", true)
    }

    private fun files(path: String, count: Int = 1) = buildJsonObject {
        put("paths", JsonArray(List(count) { JsonPrimitive(path) }))
        put("complete", false)
    }

    @Test
    fun addedAgentChoicesUseTheSameWireFormWhenStartingAndChanging() {
        val selected = mapOf("profile" to "writer", "mode" to "plan")
        val started = startSession("p", "acpink", acpOptions = selected)
        val changed = setModel("s", null, null, acpOptions = selected)
        val expected =
            Json.parseToJsonElement(
                """[{"id":"profile","value":"writer"},{"id":"mode","value":"plan"}]"""
            )
        assertEquals(expected, started.params["acpOptions"])
        assertEquals(expected, changed.params["acpOptions"])
        assertFalse("acpOptions" in startSession("p", "acpink").params)
        assertFalse("acpOptions" in setModel("s", null, null).params)
        assertEquals(
            JsonArray(emptyList()),
            setModel("s", null, null, acpOptions = emptyMap()).params["acpOptions"],
        )
        val offers = acpOffers("acpink", FileTarget.Project("p"), "model")
        assertEquals(
            Json.parseToJsonElement(
                """{"agent":"acpink","target":{"project":"p"},"model":"model"}"""
            ),
            offers.params,
        )
        val parsed =
            SessionMethods.acpOffers.result(
                Json.parseToJsonElement(
                        """{"options":[],"known":true,"commands":[],"auth":[{"kind":"environment","id":"key","name":"Account key","variables":["INK_TOKEN"]}]}"""
                    )
                    .jsonObject
            )
        assertTrue(parsed.commands.known)
        assertEquals(listOf("INK_TOKEN"), parsed.auth.single().variables)
    }

    @Test
    fun requiredNullableCommandFieldsAndNameRules() {
        fun read(raw: JsonObject) = SessionMethods.commands.result(commands(raw)).commands.single()
        assertEquals(AgentCommand("🐋", null, null), read(row))
        assertEquals("a/b\u202e", read(row.with("name", "a/b\u202e")).name)
        for (name in
            listOf("/a", "a b", "a\u00a0", "a\ufeff", "\t", "\u0000", "a\u009f")) assertThrows(
            JsonReadException::class.java
        ) {
            read(row.with("name", name))
        }
        for ((key, max) in mapOf("name" to 100, "hint" to 200, "description" to 1000)) {
            assertThrows(JsonReadException::class.java) { read(JsonObject(row - key)) }
            for (size in listOf(0, 1, max, max + 1)) {
                val raw = row.with(key, "🐋".repeat(size))
                if (size in 1..max) read(raw)
                else assertThrows(JsonReadException::class.java) { read(raw) }
            }
        }
        assertThrows(JsonReadException::class.java) { read(row.with("name", JsonNull)) }
    }

    @Test
    fun localSkillTextUsesTheExactNameAndMessageLimit() {
        val listed = buildJsonObject {
            putJsonArray("skills") {
                add(row.with("canInsertText", JsonPrimitive(true)))
                add(row.with("name", "remote"))
            }
        }
        val result = SessionMethods.skills.result(listed)
        assertNull(result.localFailure)
        val skills = result.skills
        assertTrue(skills.all { it.skill })
        assertEquals(listOf(true, false), skills.map { it.canInsertText })
        val problem = "Could not read the local skills. Try again."
        val failed = SessionMethods.skills.result(listed.with("localFailure", problem))
        assertEquals(problem, failed.localFailure)
        assertEquals(skills, failed.skills)
        val target = FileTarget.Session("s")
        val call = readSkill("pi", target, "skill:notes")
        assertEquals("skills.read", call.method.name)
        assertEquals(
            buildJsonObject {
                put("agent", "pi")
                putJsonObject("target") { put("session", "s") }
                put("name", "skill:notes")
            },
            call.params,
        )
        for (name in listOf("", "/notes", "two words", "🐋".repeat(101))) {
            assertThrows(IllegalArgumentException::class.java) { readSkill("pi", target, name) }
        }
        assertThrows(IllegalArgumentException::class.java) { readSkill("!", target, "notes") }
        fun read(text: String) = call.method.result(buildJsonObject { put("text", text) })
        val full = "🐋".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        assertEquals(full, read(full))
        for (body in listOf("", "\t\n \uFEFF", full + "!")) {
            assertThrows(JsonReadException::class.java) { read(body) }
        }
    }

    @Test
    fun relativePathsMatchGitRules() {
        fun read(path: String) = SessionMethods.findFiles.result(files(path)).paths.single()
        for (path in
            listOf(
                "",
                "a\u0000",
                "/a",
                "a/",
                "a//b",
                "./x",
                "a/../b",
                ".git",
                "a/.GiT/b",
                "🐋".repeat(4097),
            )) assertThrows(JsonReadException::class.java) { read(path) }
        for (path in listOf("a", ".github/a b", "a\\b", "🐋".repeat(4096))) assertEquals(
            path,
            read(path),
        )
    }

    @Test
    fun maximumListsFitTheirEnvelopes() {
        val command =
            row.with("name", "x".repeat(100))
                .with("hint", "\u0001".repeat(200))
                .with("description", "\u0001".repeat(1000))
        val list = commands(command, 500)
        val paths = files("\u0001".repeat(4096), 50)
        val bytes =
            encodeMessage(Reply.Success(MAX_SAFE_INTEGER, list))
                .decodeToString()
                .replace("x", "\\u0078")
                .encodeToByteArray()
        assertTrue(bytes.size < 4 * 1024 * 1024)
        assertTrue(encodeMessage(Reply.Success(MAX_SAFE_INTEGER, paths)).size < 2 * 1024 * 1024)
        assertEquals(500, SessionMethods.commands.result(list).commands.size)
        assertEquals(50, SessionMethods.findFiles.result(paths).paths.size)
        assertThrows(JsonReadException::class.java) {
            SessionMethods.commands.result(commands(row, 501))
        }
        assertThrows(JsonReadException::class.java) {
            SessionMethods.findFiles.result(files("a", 51))
        }
    }

    @Test
    fun targetsAndQueriesCountCodePoints() {
        for (id in listOf("", "a", "🐋".repeat(200), "🐋".repeat(201))) {
            val calls =
                listOf(
                    { listCommands(id) },
                    { findFiles(FileTarget.Project(id), "") },
                    { findFiles(FileTarget.Session(id), "") },
                )
            for (call in calls) {
                if (id.isEmpty() || id.codePointCount(0, id.length) > 200)
                    assertThrows(IllegalArgumentException::class.java) { assertNotNull(call()) }
                else assertNotNull(call())
            }
        }
        val target = FileTarget.Session("s")
        val query = "🐋".repeat(200)
        assertEquals(query, findFiles(target, query).params.str("query"))
        assertThrows(IllegalArgumentException::class.java) { findFiles(target, query + "x") }
    }
}
