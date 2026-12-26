package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ForgeWritesTest {
    private val repo = ForgeRepository("github", "owner", "name")
    private val d = ForgeDestination("a/b", repo, "person")

    private fun rejects(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    private fun sample(method: SessionMethod<*>) =
        ExportedExamples.table("methods").obj(method.name).objects("result").first()

    @Test
    fun destinationAndNumbers() {
        fun bound(max: Int, make: (String) -> ForgeDestination) {
            for (n in listOf(1, max)) make("🐳".repeat(n)).comment(1, "a")
            for (bad in listOf("", "a\u0000", "🐳".repeat(max + 1))) rejects {
                make(bad).comment(1, "a")
            }
        }
        bound(200) { d.copy(project = it) }
        bound(39) { d.copy(login = it) }
        bound(39) { d.copy(repository = repo.copy(owner = it)) }
        bound(100) { d.copy(repository = repo.copy(name = it)) }
        rejects { d.copy(login = "a\n").labels(1, emptyList()) }
        rejects { d.copy(repository = repo.copy(forge = "other")).comment(1, "a") }
        for (n in listOf(1, Int.MAX_VALUE)) {
            d.child(n, 2, false)
            d.state(2, true, "duplicate", n)
            d.milestone(2, n)
            d.create("a", "", emptyList(), emptyList(), n, n)
        }
        for (n in listOf(0, -1)) {
            rejects { d.comment(n, "x") }
            rejects { d.child(1, n, true) }
            rejects { d.milestone(1, n) }
            rejects { d.create("a", "", emptyList(), emptyList(), null, n) }
            rejects { d.state(2, true, "duplicate", n) }
        }
        rejects { d.child(1, 1, false) }
        rejects { d.state(1, true, "duplicate", 1) }
        rejects { d.state(1, true, "duplicate") }
        rejects { d.state(1, true, "completed", 2) }
        rejects { d.state(1, false, "completed") }
        rejects { d.state(1, true, "other") }
        d.edit(1, 0, null, "")
        d.edit(1, MAX_SAFE_INTEGER, "new", null)
        for (n in listOf(-1L, MAX_SAFE_INTEGER + 1)) rejects { d.edit(1, n, null, "") }
        rejects { d.edit(1, 1, null, null) }
        for (attempt in listOf(0L, MAX_SAFE_INTEGER + 1)) rejects { d.cancel("1", attempt) }
        for (id in listOf("1", "9".repeat(40))) {
            d.rerun(id, true)
            d.approveRun(id, "a".repeat(40))
            d.cancel(id, 2)
        }
        for (id in listOf("", "0", "01", "a", "1\u0000", "9".repeat(41))) {
            rejects { d.rerun(id, false) }
            rejects { d.approveRun(id, "a".repeat(40)) }
            rejects { d.cancel(id, 2) }
        }
    }

    @Test
    fun rawTextAndReplacementLimits() {
        assertEquals("🐳", d.edit(1, 0, " \uFEFF🐳 ", null).params.str("title"))
        d.edit(1, 0, "🐳".repeat(256), "🐳".repeat(65536))
        for (bad in
            listOf("", " ", "\uFEFF", " " + "🐳".repeat(256)) +
                "\u0000\r\n\u0085\u2028\u2029".map { "a$it" }) rejects { d.edit(1, 0, bad, null) }
        for (bad in listOf("\u0000", "🐳".repeat(65537))) rejects { d.edit(1, 0, null, bad) }
        for (bad in
            listOf(
                "",
                " ",
                "\u0000",
                "\uFEFF",
                FORGE_FOOTER,
                " \n$FORGE_FOOTER\r\n$FORGE_FOOTER  ",
                "a\uD800",
                "\uDC00",
                "a\u0085",
                "a\u007f",
                "a\u0001",
                "🐳".repeat(65504),
            )) {
            rejects { d.comment(1, bad) }
            rejects { d.state(1, true, "completed", comment = bad) }
        }
        for (good in
            listOf(
                "a",
                "🐳".repeat(65503),
                "\t\r\nx\n\n$FORGE_FOOTER",
                "x$FORGE_FOOTER",
            )) assertEquals(good, d.comment(1, good).params.str("body"))
        for (people in listOf(false, true)) {
            val count = if (people) 10 else 50
            val limit = if (people) 39 else 100
            fun send(names: List<String>) =
                if (people) d.assignees(1, names) else d.labels(1, names)
            send(emptyList())
            send(List(count) { it.toString() })
            send(listOf("🐳".repeat(limit)))
            send(listOf("ı", "I"))
            rejects { send(List(count + 1) { it.toString() }) }
            rejects { send(listOf("a", "A")) }
            rejects { send(listOf("İ", "i\u0307")) }
            for (bad in
                listOf("", "\u0000", "🐳".repeat(limit + 1), if (people) "a\t" else " ")) rejects {
                send(listOf(bad))
            }
        }
    }

    @Test
    fun maximumEscapedFramesAndMalformedResults() {
        val escape = "\u0001"
        val labels = List(50) { it.toString().padStart(100, escape.single()) }
        val people = List(10) { it.toString() + "🐳".repeat(38) }
        val id = "9".repeat(40)
        val comment = "🐳".repeat(65503)
        val title = escape.repeat(256)
        val body = escape.repeat(65536)
        val n = Int.MAX_VALUE
        val calls =
            listOf(
                d.create(title, body, labels, people, n, n),
                d.edit(n, MAX_SAFE_INTEGER, title, body),
                d.state(n, true, "duplicate", n - 1, comment),
                d.comment(n, comment),
                d.labels(n, labels),
                d.assignees(n, people),
                d.milestone(n, n),
                d.child(n, 1, false),
                d.child(n, 1, true),
                d.rerun(id, true),
                d.approveRun(id, "a".repeat(64)),
                d.cancel(id, 2),
            )
        assertEquals(ForgeWrites.methods - PullWrites.methods, calls.map { it.method }.toSet())
        fun fits(message: Message) {
            val size = encodeMessage(message).size
            assertTrue(size < 1024 * 1024 && size < ProtocolLimits.MAX_FRAME_LENGTH)
        }
        for (call in calls) {
            val method = call.method
            fits(Request(MAX_SAFE_INTEGER, method.name, call.params))
            var raw = sample(method)
            val key = raw.keys.first()
            assertThrows(JsonReadException::class.java) {
                method.result(raw.with(key, JsonPrimitive(true)))
            }
            if ("issue" in raw)
                raw =
                    raw.with(
                        "issue",
                        raw.obj("issue")
                            .with("title", escape.repeat(300))
                            .with("url", escape.repeat(2000)),
                    )
            if ("comment" in raw) raw = raw.with("comment", raw.obj("comment").with("body", body))
            if ("run" in raw)
                raw =
                    raw.with(
                        "run",
                        raw.obj("run")
                            .with("title", escape.repeat(300))
                            .with("workflow", escape.repeat(200)),
                    )
            if (method == ForgeWrites.createIssue)
                for (field in listOf("metadataFailed", "parentFailed")) {
                    for (bad in
                        listOf(
                            JsonNull,
                            JsonPrimitive(""),
                            JsonPrimitive("🐳".repeat(1001)),
                        )) assertThrows(JsonReadException::class.java) {
                        method.result(raw.with(field, bad))
                    }
                    raw = raw.with(field, escape.repeat(1000))
                }
            for ((field, size) in mapOf("labels" to 50, "assignees" to 10)) if (field in raw) {
                val entry = raw.objects(field).first()
                assertThrows(JsonReadException::class.java) {
                    method.result(raw.with(field, JsonArray(List(size + 1) { entry })))
                }
                raw = raw.with(field, JsonArray(List(size) { entry }))
            }
            method.result(raw.with("unknown", "ignored"))
            fits(Reply.Success(MAX_SAFE_INTEGER, raw))
        }
    }

    @Test
    fun creationValidatesTitleAndBodyIndependently() {
        rejects { d.create(" ", "valid", emptyList(), emptyList(), null, null) }
        rejects { d.create("valid", "x".repeat(65537), emptyList(), emptyList(), null, null) }
    }
}
