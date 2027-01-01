package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SessionListMethodsTest {
    @Test
    fun guardedListChangesKeepTheSessionRevisionAndSnoozeExpectation() {
        val revision = Cursor("list", 7)
        val wake = snoozeSession("s", null, 91, ifUnchanged = revision)
        assertEquals(JsonPrimitive(91), wake.params["expected"])
        assertEquals(JsonNull, wake.params["until"])
        for (call in
            listOf(
                pinSession("s", true, ifUnchanged = revision),
                wake,
                archiveSession("s", true, revision),
            )) {
            val guard = call.params.getValue("ifUnchanged").jsonObject
            assertEquals("list", guard.str("epoch"))
            assertEquals(7L, guard.num("seq"))
        }
        for (call in
            listOf(
                pinSession("s", false),
                snoozeSession("s", null),
                archiveSession("s", true),
            )) assertFalse("ifUnchanged" in call.params)
        assertThrows(IllegalArgumentException::class.java) {
            archiveSession("s", true, Cursor("list", -1))
        }
    }

    @Test
    fun trimOnlyJavaScriptWhitespaceAndCountCodePoints() {
        val title = "🐋".repeat(100)
        assertEquals(title, sessionTitle("\uFEFF\t$title\u00a0\u2029"))
        assertEquals("\u0085", sessionTitle("\u0085"))
        assertEquals(title, sessionTitle(" ".repeat(900) + title))
        assertNull(sessionTitle(" ".repeat(901) + title))
        assertTrue(fitsTitleInput("🐋".repeat(1000)))
        assertFalse(fitsTitleInput("🐋".repeat(1001)))
        for (bad in
            listOf("", " \n\uFEFF", title + "x", "\ud800", "\udfff", "a\u007fb") +
                (0..31).map { "a" + it.toChar() + "b" }) {
            assertNull(sessionTitle(bad))
            assertThrows(IllegalArgumentException::class.java) { renameSession("s", bad) }
        }
    }

    @Test
    fun aSuggestionAndItsUndoNameTheTitleTheyReplace() {
        val call = suggestName("s", "Before")
        assertEquals("sessions.suggestName", call.method.name)
        assertEquals("Before", call.params.str("title"))
        val next = call.method.result(buildJsonObject { put("title", "After") })
        assertEquals("After", renameSession("s", "Before", next).params.str("expected"))
        assertFalse("expected" in renameSession("s", "Before").params)
    }

    @Test
    fun escapedInputFitsAndNumbersAreSafe() {
        val id = "\u0001".repeat(200)
        val input = "\u000B".repeat(900) + "\"".repeat(100)
        val call = renameSession(id, input)
        assertEquals("\"".repeat(100), call.params.str("title"))
        val request = Request(MAX_SAFE_INTEGER, call.method.name, call.params.with("title", input))
        assertTrue(encodeMessage(request).size <= 16 * 1024)
        for (n in listOf(0L, UNTIL_WOKEN, MAX_SAFE_INTEGER)) {
            assertEquals(n, markRead(id, n).params.num("seq"))
            assertEquals(n, snoozeSession(id, n).params.num("until"))
        }
        for (n in listOf(-1L, MAX_SAFE_INTEGER + 1)) {
            assertThrows(IllegalArgumentException::class.java) { markRead(id, n) }
            assertThrows(IllegalArgumentException::class.java) { snoozeSession(id, n) }
        }
        for (bad in listOf("", id + "x")) assertThrows(IllegalArgumentException::class.java) {
            pinSession(bad, true)
        }
    }

    @Test
    fun startReadsListFieldsToo() {
        val raw = ExportedExamples.table("methods").obj("sessions.start").objects("result").first()
        val session = raw.obj("session")
        fun read(data: JsonObject) =
            SessionMethods.start.result(raw.with("session", session.with("data", data))).data
        val data = session.obj("data")
        val updated =
            data
                .with("unread", JsonPrimitive(true))
                .with("pinnedAt", JsonPrimitive(1))
                .with("snoozedUntil", JsonPrimitive(2))
        assertEquals(read(data).copy(unread = true, pinnedAt = 1, snoozedUntil = 2), read(updated))
        val manual = read(data.with("snoozedUntil", JsonPrimitive(UNTIL_WOKEN)))
        assertEquals(UNTIL_WOKEN, manual.snoozedUntil)
        assertThrows(JsonReadException::class.java) { read(data.with("archivedAt", "1")) }
    }

    @Test
    fun markUnreadRequiresABoundedSessionId() {
        val max = "🐋".repeat(200)
        assertEquals(max, markUnread(max).params.str("session"))
        for (bad in listOf("", max + "x")) assertThrows(IllegalArgumentException::class.java) {
            markUnread(bad)
        }
    }
}
