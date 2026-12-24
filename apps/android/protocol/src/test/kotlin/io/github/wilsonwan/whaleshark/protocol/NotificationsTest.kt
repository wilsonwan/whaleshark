package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class NotificationsTest {
    private val events = ExportedExamples.table("events").objects("notifications.sent")
    private val event = events.first()
    private val notice = event.obj("notification")
    private val request = notice.obj("request")

    @Test
    fun exportedEventsAndExtraFields() {
        val server = FakeServer().apply { accept() }
        val received = mutableListOf<SentNotification>()
        server.connection.addEventListener {
            received.add((it as KnownEvent.NotificationSent).sent)
        }
        for (raw in events) server.receive(
            encodeMessage(Event("notifications.sent", raw.with("future", "field")))
        )
        assertEquals(events.map(::readSentNotification), received)
        assertEquals(
            listOf(
                "needs-you",
                "finished",
                "failed",
                "future-cause",
                "guests-on",
                "device-let-in",
            ),
            received.map { it.notification.cause },
        )
        val (guest, device) = received.takeLast(2).map { it.notification }
        assertEquals(NoticeSubject("switch", NoticeAbout.GUEST), guest.subject)
        assertEquals("Guest links were switched on", guest.title)
        assertEquals(deviceChange("AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="), device.subject)
        assertEquals("device-_-8", deviceChange("/+8=").id)
        assertEquals("Pixel 11 was let in", device.title)
        assertEquals("0123456789ab", device.by)
        assertEquals(request.str("id"), received.first().notification.request?.id)
    }

    @Test
    fun fullReplyAndBounds() {
        val id = "A9-" + "x".repeat(61)
        val text = "🐳".repeat(64)
        val full =
            notice
                .with("session", "🐳".repeat(200))
                .with("id", id)
                .with("cause", "a".repeat(64))
                .with("at", JsonPrimitive(MAX_SAFE_INTEGER))
                .with("request", request.with("id", id).with("kind", text))
        fun reply(size: Int) = buildJsonObject {
            put("epoch", "🐳".repeat(100))
            put("notifications", JsonArray(List(size) { full }))
        }
        assertTrue(encodeMessage(Reply.Success(0, reply(100))).size < 300 * 1024)
        assertEquals(100, SessionMethods.notifications.result(reply(100)).notifications.size)
        assertThrows(JsonReadException::class.java) {
            SessionMethods.notifications.result(reply(101))
        }
        val oneBad = buildJsonObject {
            put("epoch", "e")
            put("notifications", JsonArray(listOf(full, notice.with("id", ""), full)))
        }
        assertEquals(2, SessionMethods.notifications.result(oneBad).notifications.size)
        for (bad in
            listOf(
                JsonObject(notice - "request"),
                notice.with("request", JsonNull),
                notice.with("request", request.with("id", "a_b")),
                notice.with("request", request.with("id", id + "1")),
                notice.with("request", request.with("kind", text + "a")),
                notice.with("request", request.with("kind", "")),
                notice.with("session", ""),
                full.with("session", "🐳".repeat(201)),
                notice.with("at", JsonPrimitive(-1)),
                notice.with("at", JsonPrimitive(MAX_SAFE_INTEGER + 1)),
                notice.with("at", JsonPrimitive(1.1)),
                notice.with("id", ""),
                notice.with("id", "🐳"),
                notice.with("id", id + "x"),
            ) +
                listOf("", "a".repeat(65), "zz-", "a--a", "-a", "A", "a1").map {
                    notice.with("cause", it)
                }) {
            assertEventLeftOut("notifications.sent", event.with("notification", bad))
        }
        for (epoch in listOf("", "🐳".repeat(101))) assertThrows(JsonReadException::class.java) {
            readSentNotification(event.with("epoch", epoch))
        }
    }
}
