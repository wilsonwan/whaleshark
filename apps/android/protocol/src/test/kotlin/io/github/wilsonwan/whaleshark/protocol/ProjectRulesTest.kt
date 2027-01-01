package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ProjectRulesTest {
    private val listing =
        ExportedExamples.table("methods").obj("folders.list").objects("result").first()
    private val entry = listing.objects("entries").first()
    private val project =
        ExportedExamples.table("methods")
            .obj("projects.rename")
            .objects("result")
            .first()
            .obj("project")
    private val id = "😀".repeat(200)
    private val path = "/" + "😀".repeat(4095)
    private val name = "😀".repeat(100)

    @Test
    fun requestBounds() {
        assertTrue(listFolders().params.isEmpty())
        assertFalse(listFolders(hidden = false).params.flag("hidden"))
        assertTrue(listFolders(hidden = true).params.flag("hidden"))
        assertEquals("/raw ", entryPath("/", "raw "))
        assertEquals("/a/b", entryPath("/a", "b"))
        assertEquals("/a/b", entryPath("/a/", "b"))
        val windows = listOf("C:\\Code", "d:/Code", "~\\Code", "\\\\?\\C:\\Code", "C:\\..\\..")
        for (value in listOf(path, "/", "~", "~/a ", "/\t") + windows) {
            assertEquals(value, listFolders(value).params.str("path"))
            assertEquals(value, addProject(value).params.str("path"))
        }
        for (value in
            listOf(
                "",
                "a",
                " ~",
                "~abc",
                "C:",
                "C:Code",
                "\\\\?/C:\\Code",
                "\\\\?\\C:\\..\\UNC\\server\\share",
                "\\\\?\\D:/code/.",
                "\\\\?\\C:\\.\\work",
                "\\\\server\\share",
                "\\\\?\\UNC\\server\\share",
                "C:\\Code\u0000",
                "/a\u0000",
                "~/\u0000",
                path + "x",
                entryPath(path, "a"),
            )) {
            assertThrows(IllegalArgumentException::class.java) { listFolders(value) }
            assertThrows(IllegalArgumentException::class.java) { addProject(value) }
        }
        val raw = "\t\u000b\r\n\uFEFF\u2028\u2029\u00a0" + name + " ".repeat(892)
        assertEquals(name, renameProject(id, raw).params.str("name"))
        for (value in
            listOf("", " \t", "a\tb", "\u001cx", "x\u0085", "\u007f", raw + " ", name + "a")) {
            assertNull(projectName(value))
            assertThrows(IllegalArgumentException::class.java) { renameProject(id, value) }
        }
        for (value in listOf("", id + "a")) {
            assertThrows(IllegalArgumentException::class.java) { renameProject(value, name) }
            assertThrows(IllegalArgumentException::class.java) {
                setProjectTrust(value, ProjectTrust.ASK)
            }
        }
        for (trust in ProjectTrust.entries) assertEquals(
            trust.wire,
            setProjectTrust(id, trust).params.str("trust"),
        )
    }

    private fun bad(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    @Test
    fun projectFields() {
        val readers =
            listOf<(JsonObject) -> Project>(
                { SessionMethods.addProject.result(it).project },
                { SessionMethods.renameProject.result(it) },
            )
        for (reader in readers) {
            fun read(row: JsonObject) = reader(buildJsonObject { put("project", row) })
            assertNull(read(project).data.trust)
            for ((key, max) in
                mapOf("id" to id, "name" to name, "path" to path, "trust" to "🐋".repeat(64))) {
                val row = project.with(key, max)
                val value = read(row)
                if (key == "trust") assertEquals(ProjectTrust.ASK, value.data.trust)
                assertEquals(value, read(row.with("extra", "ignored")))
                if (key != "trust") bad { read(JsonObject(row - key)) }
                bad { read(row.with(key, JsonNull)) }
                bad { read(row.with(key, "")) }
                bad { read(row.with(key, max + "a")) }
            }
            for (trust in ProjectTrust.entries) assertEquals(
                trust,
                read(project.with("trust", trust.wire)).data.trust,
            )
        }
    }

    @Test
    fun variableNamesAndSecrets() {
        fun read(row: JsonObject) =
            SessionMethods.addProject.result(buildJsonObject { put("project", row) }).project.data
        fun env(vararg rows: JsonObject) = project.with("env", JsonArray(rows.toList()))
        fun plain(name: String) = buildJsonObject {
            put("name", name)
            put("value", "x")
        }
        fun secret(name: String) = buildJsonObject {
            put("name", name)
            put("secret", true)
        }
        assertEquals(emptyList<String>(), read(project).variables)
        val longest = "_" + "a".repeat(127)
        assertEquals(
            listOf("API_BASE", longest),
            read(env(plain("API_BASE"), secret(longest))).variables,
        )
        assertEquals(
            listOf(EnvironmentVariable("API_BASE", "x"), EnvironmentVariable(longest, null)),
            read(env(plain("API_BASE"), secret(longest))).env,
        )
        bad { read(env(plain("KEY"), secret("KEY"))) }
        bad { read(env(secret("KEY").with("value", JsonPrimitive("hidden")))) }
        assertEquals(32, read(env(*Array(32) { secret("V$it") })).variables.size)
        bad { read(env(*Array(33) { secret("V$it") })) }
        for (name in listOf("", "1A", "A-B", longest + "a", "É")) bad { read(env(secret(name))) }
        bad { read(project.with("env", JsonNull)) }
        bad { read(env(buildJsonObject { put("secret", true) })) }

        val call = setProjectSecret(id, longest, "sk-value\twith tab")
        assertEquals(SessionMethods.setProjectSecret, call.method)
        assertEquals(longest, call.params.str("name"))
        assertFalse("sk-value" in Request(0, call.method.name, call.params).toString())
        assertEquals(JsonNull, setProjectSecret(id, "A", null).params.getValue("value"))
        assertTrue(validSecretValue("🐋".repeat(4096)))
        assertTrue(validSecretValue("a".repeat(16384)))
        for (value in
            listOf(
                "",
                "a".repeat(16385),
                "🐋".repeat(4096) + "a",
                "a\nb",
                "\u0000",
                "\u2028",
                "\ud800x",
            )) assertThrows(IllegalArgumentException::class.java) {
            setProjectSecret(id, "A", value)
        }
        for (name in listOf("", "1A", longest + "a")) assertThrows(
            IllegalArgumentException::class.java
        ) {
            setProjectSecret(id, name, "value")
        }
        assertThrows(IllegalArgumentException::class.java) { setProjectSecret("", "A", "value") }
    }

    @Test
    fun listingFieldsAndCap() {
        fun read(row: JsonObject) = SessionMethods.folders.result(row)
        fun rows(vararg items: JsonObject) = listing.with("entries", JsonArray(items.toList()))
        val full = listing.with("project", id)
        assertEquals(id, read(full).project)
        assertNull(read(full.with("parent", JsonNull)).parent)
        for (key in full.keys) {
            if (key != "project") bad { read(JsonObject(full - key)) }
            bad { read(full.with(key, JsonPrimitive(1))) }
        }
        for (key in entry.keys) {
            if (key != "project") bad { read(rows(JsonObject(entry - key))) }
            bad { read(rows(entry.with(key, JsonNull))) }
        }
        for (key in listOf("path", "home", "parent", "project")) {
            val max = if (key == "project") id else path
            read(full.with(key, max))
            for (value in listOf("", max + "x")) bad { read(full.with(key, value)) }
        }
        for (key in listOf("project", "name")) {
            val max = if (key == "project") id else path
            read(rows(entry.with(key, max)))
            for (value in listOf("", max + "x")) bad { read(rows(entry.with(key, value))) }
        }
        assertEquals(read(rows(entry)), read(rows(entry.with("extra", "ignored"))))
        val first = List(2000) { entry.with("name", "$it") }
        val exact = read(listing.with("entries", JsonArray(first)))
        assertEquals(2000, exact.entries.size)
        assertFalse(exact.truncated)
        assertEquals(
            exact.copy(truncated = true),
            read(listing.with("entries", JsonArray(first + listOf(entry)))),
        )
    }

    @Test
    fun refusalStringsCanFillAFrame() = runTest {
        for (key in listOf("code", "message")) {
            val server = FakeServer().apply { accept() }
            val call =
                async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { server.connection.call("folders.list") }
                }
            val other = if (key == "code") "message" else "code"
            val template = """{"type":"reply","id":0,"error":{"$other":"later","$key":""}}"""
            val size = ProtocolLimits.MAX_FRAME_LENGTH - 1 - template.length
            server.send(template.replace("\"\"", "\"" + "x".repeat(size) + "\""))
            val error =
                ((call.await().exceptionOrNull() as CallException).failure as CallFailure.Server)
                    .error
            assertEquals(size, if (key == "code") error.code.length else error.message.length)
            assertTrue(server.connection.state.value is ConnectionState.Open)
        }
    }

    @Test
    fun aFolderNameFollowsTheServersRules() {
        assertEquals("My app", folderName("  My app\n"))
        assertEquals("é".repeat(127), folderName("é".repeat(127)))
        for (bad in
            listOf(
                "",
                " ",
                ".",
                "..",
                "-x",
                "a/b",
                "a\u0000b",
                "é".repeat(128),
                "\uD800",
            )) assertNull(bad, folderName(bad))
    }
}
