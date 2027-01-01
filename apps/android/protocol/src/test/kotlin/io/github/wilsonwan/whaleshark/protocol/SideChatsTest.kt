package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class SideChatsTest {
    @Test
    fun quickRepliesCarryTheMessageTheyAnswer() {
        val name = "quickReplies.changed"
        val raw = ExportedExamples.table("events").objects(name).first()
        assertEquals(
            QuickReply(
                raw.str("session"),
                raw.str("message"),
                raw.str("text"),
                raw.flag("complete"),
            ),
            readQuickReply(Event(name, raw)),
        )
        assertNull(readQuickReply(Event(name, JsonObject(emptyMap()))))
        val oversized = JsonObject(raw + ("text" to JsonPrimitive("x".repeat(8193))))
        assertNull(readQuickReply(Event(name, oversized)))
    }

    private fun assertSame(raw: JsonObject, chat: SideChat) =
        assertEquals(
            SideChat(
                raw.str("id"),
                raw.str("session"),
                raw.flag("working"),
                raw.flag("empty"),
                raw.flag("costsMore"),
                raw.flag("deleted"),
            ),
            chat,
        )

    @Test
    fun aChangeHoldsTheWholeState() {
        for (raw in ExportedExamples.table("events").objects("sideChats.changed")) assertSame(
            raw,
            checkNotNull(readSideChatEvent(Event("sideChats.changed", raw))),
        )
        assertNull(readSideChatEvent(Event("sideChats.later", JsonObject(emptyMap()))))
    }

    @Test
    fun openingAndRestoringGiveTheChat() {
        val methods = ExportedExamples.table("methods")
        for (call in listOf(SideChats.open("s"), SideChats.restore("c"))) {
            for (raw in methods.obj(call.method.name).objects("result")) assertSame(
                raw.obj("chat"),
                call.method.result(raw),
            )
        }
    }

    @Test
    fun aListChangeNamesOnlyItsSession() {
        val name = "sideChats.listChanged"
        val raw = ExportedExamples.table("events").objects(name).first()
        assertEquals(raw.str("session"), readSideChatListEvent(Event(name, raw)))
        assertThrows(IllegalArgumentException::class.java) {
            SideChats.open("s", create = true, chat = "c")
        }
        assertThrows(IllegalArgumentException::class.java) {
            SideChats.open("s", replace = "a", chat = "b")
        }
    }

    @Test
    fun aQuestionNeedsWords() {
        assertThrows(IllegalArgumentException::class.java) { SideChats.send("c", " \n") }
    }
}
