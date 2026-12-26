package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ArchivesTest {
    private val max = MAX_SAFE_INTEGER
    private val escaped = "\u0001".repeat(200)

    @Test
    fun queriesIdsAndExactPositions() {
        val query = "🐋".repeat(200)
        assertTrue(archivedSessions().params.isEmpty())
        for (at in listOf(0L, max)) {
            val call = archivedSessions(ArchivePlace(at, escaped), query)
            assertEquals(query, call.params.str("query"))
            assertEquals(escaped, call.params.obj("before").str("id"))
            assertEquals(at, call.params.obj("before").num("at"))
        }
        for (bad in listOf("", "\uFEFF \t\u00a0", query + "x", "🐋".repeat(201))) assertThrows(
            IllegalArgumentException::class.java
        ) {
            archivedSessions(query = bad)
        }
        for (at in listOf(-1L, max + 1)) assertThrows(IllegalArgumentException::class.java) {
            archivedSessions(ArchivePlace(at, "s"))
        }
        val ids = (1..100).map { it.toString().padStart(200, 'x') }
        assertEquals(100, getSessions(ids).params.getValue("sessions").jsonArray.size)
        for (bad in
            listOf(
                emptyList(),
                listOf("s", "s"),
                ids + "s",
                listOf(""),
                listOf(escaped + "x"),
            )) assertThrows(IllegalArgumentException::class.java) { getSessions(bad) }
        for (bad in listOf("", escaped + "x")) {
            assertThrows(IllegalArgumentException::class.java) { archiveSession(bad, true) }
            assertThrows(IllegalArgumentException::class.java) {
                archivedSessions(ArchivePlace(0, bad))
            }
        }
    }

    @Test
    fun searchReturnsTheCursorIncludingWhereToResumeOrdinaryMatches() {
        val page =
            """{"epoch":"e","sessions":[],"next":{"at":1,"id":"a","resume":{"phase":"exact","after":{"at":2,"id":"b"}}}}"""
        val fields = Fields(Json.parseToJsonElement(page).jsonObject, "page")
        val next = readArchived(fields).next
        assertEquals(fields.required("next"), archivedSessions(next, "cache").params["before"])
    }

    private fun row(index: Int) = buildJsonObject {
        put("kind", "session")
        put("id", index.toString().padStart(200, '\u0001'))
        put("seq", max)
        putJsonObject("data") {
            for (field in listOf("project", "startedBy", "parent")) put(field, escaped)
            put("schedule", "s".repeat(22))
            put("agent", "a".repeat(64))
            put("title", "\\".repeat(100))
            put("state", "needs-you")
            for (field in
                listOf("created", "lastActivity", "archivedAt", "snoozedUntil", "pinnedAt")) put(
                field,
                max,
            )
            put("unread", true)
            put("mode", escaped.take(64))
            put("model", "a".repeat(100))
            put("thinkingLevel", "t".repeat(32))
            putJsonObject("context") {
                put("used", max)
                put("limit", max)
            }
            putJsonObject("hold") {
                put("reason", escaped.take(80))
                put("until", max)
            }
            putJsonObject("queue") {
                put("count", 20)
                put("version", max)
            }
            putJsonObject("request") {
                put("kind", escaped.take(64))
                put("id", "r".repeat(64))
                put("seq", max)
                put("at", max)
            }
            putJsonObject("worktree") {
                put("branch", "\"".repeat(255))
                put("state", "missing")
            }
            putJsonObject("limitWait") {
                put("resetsAt", max)
                put("action", "continue")
            }
            putJsonObject("pullRequest") {
                put("number", max)
                put("state", "merged")
                put("checks", "pending")
                put("failed", 99999)
                put("pending", 99999)
            }
        }
    }

    @Test
    fun maximumRepliesFitAFrameAndOneMoreIsRejected() {
        for ((method, count) in listOf(SessionMethods.archived to 50, SessionMethods.get to 100)) {
            val page = buildJsonObject {
                put("epoch", escaped.take(100))
                put("sessions", JsonArray(List(count, ::row)))
                if (count == 50)
                    putJsonObject("next") {
                        put("at", max)
                        put("id", escaped)
                    }
                else put("missing", JsonArray(emptyList()))
            }
            val bytes = encodeMessage(Reply.Success(max, page))
            assertTrue(bytes.size <= ProtocolLimits.MAX_FRAME_LENGTH)
            val result = method.result(page)
            assertEquals(
                count,
                if (result is ArchivedPage) result.sessions.size
                else (result as FetchedSessions).sessions.size,
            )
            fun reject(value: JsonObject) {
                assertThrows(JsonReadException::class.java) { method.result(value) }
            }
            reject(page.with("sessions", JsonArray(List(count + 1, ::row))))
            for (bad in
                listOf(
                    row(0).with("kind", "project"),
                    row(0).with("seq", JsonPrimitive(-1)),
                    row(0).with("data", JsonNull),
                    row(0).with("id", ""),
                )) reject(page.with("sessions", JsonArray(listOf(bad))))
            reject(page.with("epoch", ""))
            if (count == 50) {
                reject(JsonObject(page - "next"))
                reject(page.with("next", page.obj("next").with("at", JsonPrimitive(max + 1))))
                reject(page.with("next", page.obj("next").with("id", "")))
            } else {
                fun missing(n: Int) =
                    page
                        .with("sessions", JsonArray(emptyList()))
                        .with(
                            "missing",
                            JsonArray(List(n) { JsonPrimitive(it.toString().padStart(200, 'x')) }),
                        )
                assertEquals(100, SessionMethods.get.result(missing(100)).missing.size)
                reject(missing(101))
                reject(page.with("missing", JsonArray(listOf(JsonPrimitive("")))))
                reject(JsonObject(page - "missing"))
            }
        }
    }
}
