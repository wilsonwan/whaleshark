package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PullWritesTest {
    private val d =
        ForgeDestination(
            "🐳".repeat(200),
            ForgeRepository("github", "🐳".repeat(39), "🐳".repeat(100)),
            "🐳".repeat(39),
        )
    private val head = "f".repeat(64)
    private val body = "🐳".repeat(65503)
    private val line = ReviewLine(Anchor("\\\"".repeat(2048), "old", Int.MAX_VALUE, 1), body)
    private val n = Int.MAX_VALUE

    private fun rejects(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    @Test
    fun compactEnvelopeAndReaders() {
        val title = "🐳".repeat(256)
        val description = "\u0001".repeat(65536)
        val preview = ExportedExamples.table("methods").obj("forge.previewStackMerge")
        val plan = PullWrites.previewStackMerge.result(preview.objects("result").first())
        val calls =
            listOf(
                d.lineComment(n, head, line),
                d.reply(n, "=".repeat(200), body),
                d.review(n, head, "request-changes", body, List(50) { line }),
                d.resolveThread(n, "a", true),
                d.editPull(n, MAX_SAFE_INTEGER, title, description),
                d.requestReviews(n, listOf("sky"), List(19) { "team-$it" }, false),
                d.revertPullRequest(n, title, description, true),
                d.setDraft(n, true),
                d.updateBranch(n, head),
                d.mergeStack(plan.selected, plan),
                d.merge(n, head, "main", "merge", title, description),
                d.autoMerge(n, true, "squash", head),
                d.pullState(n, true),
            )
        assertEquals(PullWrites.methods, calls.map { it.method }.toSet())
        for (call in calls) {
            val method = call.method
            val size = encodeMessage(Request(MAX_SAFE_INTEGER, method.name, call.params)).size
            assertTrue(size <= (if (method == PullWrites.review) 14 else 1) * 1024 * 1024)
            assertTrue(size < ProtocolLimits.MAX_FRAME_LENGTH)
            val examples = ExportedExamples.table("methods").obj(method.name).objects("result")
            for (raw in examples) {
                val result =
                    if ("comment" in raw)
                        raw.with("comment", raw.obj("comment").with("body", description))
                    else raw
                method.result(result.with("extra", "ignored"))
                val bytes = encodeMessage(Reply.Success(MAX_SAFE_INTEGER, result)).size
                assertTrue(bytes < 1024 * 1024 && bytes < ProtocolLimits.MAX_FRAME_LENGTH)
                for (key in result.keys) assertThrows(JsonReadException::class.java) {
                    method.result(result.with(key, JsonArray(emptyList())))
                }
            }
        }
    }

    @Test
    fun resultDiscriminantsAndIdentifiers() {
        fun invalid(method: SessionMethod<*>, value: String) {
            assertThrows(JsonReadException::class.java) {
                method.result(Json.parseToJsonElement(value).jsonObject)
            }
        }
        invalid(
            PullWrites.mergeStack,
            """{"steps":[{"number":1,"action":"merge","status":"failed"}]}""",
        )
        invalid(PullWrites.previewStackMerge, """{"method":"merge","layers":[]}""")
        invalid(PullWrites.merge, """{"merged":false,"commit":null}""")
        invalid(PullWrites.merge, """{"merged":true,"commit":"abcdef"}""")
        invalid(PullWrites.requestReviews, """{"accepted":false}""")
        invalid(PullWrites.revertPullRequest, """{"number":0}""")
        invalid(PullWrites.updateBranch, """{"accepted":false}""")
        invalid(PullWrites.review, """{"review":{"state":"pending","submittedAt":0}}""")
        invalid(PullWrites.review, """{"review":{"state":"approved","submittedAt":-1}}""")
        invalid(PullWrites.resolveThread, """{"thread":{"id":"a!","resolved":true}}""")
        invalid(PullWrites.setAutoMerge, """{"autoMerge":{"enabled":true,"method":null}}""")
        invalid(PullWrites.setAutoMerge, """{"autoMerge":{"enabled":false,"method":"merge"}}""")
        assertNull(
            PullWrites.merge
                .result(Json.parseToJsonElement("""{"merged":true,"commit":null}""").jsonObject)
                .commit
        )
    }

    @Test
    fun guardsAndOptionalFields() {
        rejects { d.requestReviews(n, emptyList(), emptyList(), true) }
        rejects { d.requestReviews(n, listOf("sky", "Sky"), emptyList(), false) }
        rejects { d.requestReviews(n, emptyList(), listOf("org/team"), false) }
        rejects { d.requestReviews(n, listOf("sky"), List(20) { "team-$it" }, false) }
        rejects { d.revertPullRequest(n, " ", "", false) }
        rejects { d.revertPullRequest(n, "Undo", "a".repeat(65537), true) }
        for (commit in listOf("a".repeat(40), head)) {
            d.review(1, commit, "approve", "", emptyList())
            d.lineComment(1, commit, line.copy(anchor = Anchor("🐳".repeat(1024), "new", 1)))
        }
        for (bad in listOf(39, 41, 63, 65).map { "A".repeat(it) } + "g".repeat(40)) {
            rejects { d.review(1, bad, "approve", "", emptyList()) }
            rejects { d.lineComment(1, bad, line) }
            rejects { d.merge(1, bad, "main", "rebase", null, null) }
            rejects { d.autoMerge(1, true, "merge", bad) }
            rejects { d.updateBranch(1, bad) }
        }
        for (id in listOf("", "a".repeat(201), "ghp_abc", "é", "bad!", "a\u0000")) {
            rejects { d.reply(1, id, "ok") }
            rejects { d.resolveThread(1, id, false) }
        }
        for (a in
            listOf(
                Anchor("a", "old", 0),
                Anchor("a", "left", 1),
                Anchor("a", "old", 1, 0),
                Anchor("a", "new", 1, 1),
                Anchor("a", "old", 1, 2),
                Anchor("🐳".repeat(1024) + "a", "old", 1),
                Anchor("../a", "old", 1),
            )) {
            rejects { d.lineComment(1, head, line.copy(anchor = a)) }
            rejects { d.review(1, head, "approve", "", listOf(line.copy(anchor = a))) }
        }
        for (bad in listOf("", FORGE_FOOTER, "\u0000", "\uD800", "\u007f", " ", body + " ")) {
            rejects { d.review(1, head, "comment", bad, emptyList()) }
            rejects { d.review(1, head, "approve", "", listOf(line.copy(body = bad))) }
            rejects { d.reply(1, "a", bad) }
            rejects { d.lineComment(1, head, line.copy(body = bad)) }
        }
        rejects { d.review(1, head, "approve", "", List(51) { line }) }
        rejects { d.review(1, head, "request-changes", "", emptyList()) }
        for (bad in listOf(" ", FORGE_FOOTER, "a\u0000", body + " ")) rejects {
            d.review(1, head, "approve", bad, emptyList())
        }
        rejects { d.review(1, head, "other", "text", emptyList()) }
        rejects { d.merge(1, head, "main", "rebase", "a", null) }
        rejects { d.merge(1, head, "main", "rebase", null, "") }
        rejects { d.merge(1, head, "main", "other", null, null) }
        rejects { d.autoMerge(1, false, "merge", null) }
        rejects { d.autoMerge(1, false, null, head) }
        rejects { d.autoMerge(1, true, null, head) }
        rejects { d.autoMerge(1, true, "merge", null) }
        rejects { d.editPull(1, 0, null, null) }
        for (time in listOf(-1, MAX_SAFE_INTEGER + 1)) rejects { d.editPull(1, time, "a", null) }
        for (title in listOf("", " ", "x".repeat(257), "a\n", "a\u0000")) {
            rejects { d.editPull(1, 1, title, null) }
            rejects { d.merge(1, head, "main", "merge", title, null) }
        }
        for (text in listOf("a\u0000", "🐳".repeat(65537))) {
            rejects { d.editPull(1, 1, null, text) }
            rejects { d.merge(1, head, "main", "squash", null, text) }
        }
    }
}
