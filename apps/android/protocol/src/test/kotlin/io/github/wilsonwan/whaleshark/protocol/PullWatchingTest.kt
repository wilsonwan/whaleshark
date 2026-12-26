package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PullWatchingTest {
    private val get = PullWatching.get
    private val watch = PullWatching.watch

    private fun sample(method: SessionMethod<*>) =
        ExportedExamples.table("methods").obj(method.name).objects("result").first()

    private val reading = sample(get)
    private val active = sample(watch).obj("watch")

    private fun rejects(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    @Test
    fun requestBounds() {
        val repo = ForgeRepository("github", "a", "b")
        fun check(n: Int, send: (String) -> Unit) {
            send("a")
            send("🐋".repeat(n))
            for (bad in listOf("", "🐋".repeat(n + 1))) assertThrows(
                IllegalArgumentException::class.java
            ) {
                send(bad)
            }
        }
        check(200) { getPullRequest(it) }
        check(200) { watchPullRequest(it, repo, 1, true) }
        check(39) { watchPullRequest("s", repo.copy(owner = it), Int.MAX_VALUE.toLong(), false) }
        check(100) { watchPullRequest("s", repo.copy(name = it), 1, true) }
        for (n in listOf(0L, 2147483648L)) assertThrows(IllegalArgumentException::class.java) {
            watchPullRequest("s", repo, n, true)
        }
        assertThrows(IllegalArgumentException::class.java) {
            watchPullRequest("s", repo.copy(forge = "other"), 1, true)
        }
    }

    @Test
    fun summaryAndFullWatch() {
        val base =
            Json.parseToJsonElement(
                    """{"number":1,"state":"open","checks":"none","failed":0,"pending":0}"""
                )
                .jsonObject
        fun read(raw: JsonObject) = readSessionPull(Fields(raw, "pullRequest"))
        assertFalse(read(base).supportsWatch)
        assertTrue(read(base.with("watch", JsonNull)).supportsWatch)
        for (state in listOf("draft", "open", "merged", "closed")) assertEquals(
            state,
            read(base.with("state", state)).state,
        )
        for (checks in listOf("failed", "pending", "passed", "none")) assertEquals(
            checks,
            read(base.with("checks", checks)).checks,
        )
        for (k in base.keys) {
            rejects { read(JsonObject(base - k)) }
            if (k in listOf("state", "checks")) continue
            rejects { read(base.with(k, "other")) }
        }
        assertEquals(UNKNOWN_WORD, read(base.with("state", "other")).state)
        assertEquals(UNKNOWN_WORD, read(base.with("checks", "other")).checks)
        assertEquals(
            MAX_SAFE_INTEGER,
            read(base.with("number", JsonPrimitive(MAX_SAFE_INTEGER))).number,
        )
        for (n in listOf(0, MAX_SAFE_INTEGER + 1)) rejects {
            read(base.with("number", JsonPrimitive(n)))
        }
        for (k in listOf("failed", "pending")) {
            read(base.with(k, JsonPrimitive(99999)))
            for (n in listOf(-1, 100000)) rejects { read(base.with(k, JsonPrimitive(n))) }
        }
        fun full(w: JsonObject) = checkNotNull(watch.result(sample(watch).with("watch", w)).watch)
        for (k in active.keys) rejects { full(JsonObject(active - k)) }
        rejects { watch.result(JsonObject(emptyMap())) }
        rejects { full(active.with("by", "later")) }
        for (k in listOf("state", "reason")) {
            val raw = active.with(k, "x-".repeat(8))
            assertEquals(full(raw).summary, read(base.with("watch", raw)).watch)
            for (v in listOf("", "x".repeat(17), "ON", "a_b", "a1")) {
                rejects { full(active.with(k, v)) }
                rejects { read(base.with("watch", active.with(k, v))) }
            }
        }
        for ((key, max) in
            mapOf(
                "since" to MAX_SAFE_INTEGER,
                "lastWakeAt" to MAX_SAFE_INTEGER,
                "until" to MAX_SAFE_INTEGER,
                "pending" to 50L,
                "wakes" to 5L,
            )) {
            for (n in listOf(0L, max)) full(active.with(key, JsonPrimitive(n)))
            for (n in listOf(-1L, max + 1)) rejects { full(active.with(key, JsonPrimitive(n))) }
        }
        assertNull(
            full(
                    active
                        .with("lastWakeAt", JsonNull)
                        .with("reason", JsonNull)
                        .with("until", JsonNull)
                )
                .lastWakeAt
        )
    }

    @Test
    fun readingAndLinkedChecks() {
        val old = get.result(JsonObject(reading - "linkedRepository" - "watch"))
        assertFalse(old.supportsWatch)
        assertNull(old.linkedRepository)
        for (k in reading.keys - listOf("linkedRepository", "watch")) rejects {
            get.result(JsonObject(reading - k))
        }
        val pull = reading.obj("pullRequest")
        fun read(p: JsonObject) = get.result(reading.with("pullRequest", p))
        for (k in pull.keys) rejects { read(JsonObject(pull - k)) }
        for (k in listOf("head", "base")) {
            read(pull.with(k, "🐋".repeat(63) + "abc"))
            rejects { read(pull.with(k, "🐋".repeat(64))) }
        }
        for (n in listOf(40, 64)) read(pull.with("headCommit", "A".repeat(n)))
        for (n in listOf(39, 41, 63, 65)) rejects { read(pull.with("headCommit", "a".repeat(n))) }
        rejects { read(pull.with("headCommit", "g".repeat(40))) }
        for ((k, n) in mapOf("title" to 300, "linkedBy" to 32, "url" to 2000)) {
            read(pull.with(k, "🐋".repeat(n)))
            rejects { read(pull.with(k, "🐋".repeat(n + 1))) }
        }
        for ((key, n) in mapOf("branch" to 4096, "suggestedBase" to 255)) {
            get.result(reading.with(key, "x".repeat(n)))
            rejects { get.result(reading.with(key, "x".repeat(n + 1))) }
        }
        for (v in
            listOf(
                "",
                "HEAD",
                "-x",
                "x.",
                "a..b",
                "@{",
                "x y",
                "a//b",
                ".x",
                "a/b.lock",
                "a\n",
                "a\u007f",
                "~",
                "^",
                ":",
                "?",
                "*",
                "[",
                "\\",
            )) rejects { get.result(reading.with("suggestedBase", v)) }
        for (k in listOf("repository", "linkedRepository")) {
            val repo = reading.obj(k)
            rejects { get.result(reading.with(k, repo.with("forge", "later"))) }
            for ((field, n) in mapOf("owner" to 39, "name" to 100)) {
                get.result(reading.with(k, repo.with(field, "🐋".repeat(n))))
                for (size in listOf(0, n + 1)) rejects {
                    get.result(reading.with(k, repo.with(field, "🐋".repeat(size))))
                }
            }
        }
        val checks = pull.obj("checks")
        assertEquals(
            1L,
            read(pull.with("checks", checks.with("held", JsonPrimitive(1))))
                .pullRequest!!
                .checks
                .held,
        )
        val item = checks.objects("items").first()
        fun items(i: JsonObject, count: Int = 1) =
            read(pull.with("checks", checks.with("items", JsonArray(List(count) { i }))))
        items(item, 100)
        rejects { items(item, 101) }
        val pair = item.with("run", "x").with("job", "y")
        for (k in listOf("run", "job")) {
            rejects { items(JsonObject(pair - k)) }
            items(pair.with(k, "🐋".repeat(40)))
            for (v in listOf("", "\n", "a".repeat(41))) rejects { items(pair.with(k, v)) }
        }
        for ((k, n) in mapOf("name" to 200, "url" to 2000)) {
            items(item.with(k, "🐋".repeat(n)))
            rejects { items(item.with(k, "🐋".repeat(n + 1))) }
        }
        for (state in listOf("passed", "failed", "pending", "skipped")) items(
            item.with("state", state)
        )
        items(item.with("state", "later"))
    }

    @Test
    fun automaticMarkers() {
        val plain = itemExamples.first { it.str("kind") == "user" && "automatic" !in it }
        for (kind in listOf("limit-reset", "job-ended", "schedule", "watch")) {
            val raw = plain.with("automatic", kind)
            assertEquals(kind, (raw.item().content as ItemContent.User).automatic)
            for (id in listOf("a", "aZ_1".repeat(16), "-")) assertEquals(
                id,
                (raw.with("automaticId", id).item().content as ItemContent.User).automaticId,
            )
            for (id in listOf("", "a.b", "🐋", "a".repeat(65))) assertEquals(
                if (kind == "watch") raw.item().content else ItemContent.Unknown,
                raw.with("automaticId", id).item().content,
            )
        }
        assertEquals(ItemContent.Unknown, plain.with("automatic", "other").item().content)
    }
}
