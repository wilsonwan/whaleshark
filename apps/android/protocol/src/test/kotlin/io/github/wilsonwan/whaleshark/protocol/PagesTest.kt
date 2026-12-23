package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PagesTest {
    private val item = itemExamples.single { it.str("kind") == "page" }
    private val result =
        ExportedExamples.table("methods").obj("pages.read").objects("result").first()
    private val record = result.obj("page")

    private fun list(count: Int, value: JsonObject = record) =
        SessionMethods.pages.result(
            buildJsonObject { put("pages", JsonArray(List(count) { value })) }
        )

    @Test
    fun invalidItemsFallBackAndBadRecordsFailBothReads() {
        fun reject(key: String, value: JsonElement) {
            val bad = record.with(key, value)
            assertEquals(
                ItemContent.Unknown,
                item.with(if (key == "id") "page" else key, value).item().content,
            )
            assertThrows(JsonReadException::class.java) { list(1, bad) }
            assertThrows(JsonReadException::class.java) {
                SessionMethods.page.result(result.with("page", bad))
            }
        }
        for (id in listOf("", "a".repeat(65), "x_y", "é", "a\n")) {
            reject("id", JsonPrimitive(id))
            assertThrows(IllegalArgumentException::class.java) { readPage("s", id) }
        }
        for (title in
            listOf(
                "",
                "🐋".repeat(121),
                "\u0001",
                "\u0081",
                "\t",
                "\n",
                "\u2028",
                "\u2029",
                "\ud800",
                "\udfff",
            )) reject("title", JsonPrimitive(title))
        for (size in listOf(-1, 4194305, 4294967296, 0.5)) reject("size", JsonPrimitive(size))
        reject("removed", JsonPrimitive("true"))
        for (version in listOf(0, 1.5, -1)) reject("version", JsonPrimitive(version))
        for (versions in listOf(0, 11)) reject("versions", JsonPrimitive(versions))
        assertThrows(IllegalArgumentException::class.java) { readPage("s", "p", 0) }
        assertThrows(IllegalArgumentException::class.java) { restorePage("s", "p", 0) }
        for (time in listOf("createdAt", "updatedAt")) {
            assertThrows(JsonReadException::class.java) {
                list(1, record.with(time, JsonPrimitive(-1)))
            }
            assertThrows(JsonReadException::class.java) { list(1, JsonObject(record - time)) }
        }
    }

    @Test
    fun inclusiveBoundsAndGrowth() {
        val id = "aZ9-".repeat(16)
        val title = "🐋".repeat(120)
        assertEquals(id, readPage("s", id).params.str("page"))
        for (size in listOf(0, 4194304)) {
            val raw =
                item
                    .with("page", id)
                    .with("title", title)
                    .with("size", JsonPrimitive(size))
                    .with("future", "field")
            assertEquals(ItemContent.Page(id, title, size, false, 3, 3), raw.item().content)
        }
        val older = JsonObject(item - "version" - "versions").item().content as ItemContent.Page
        assertNull(older.version)
        assertNull(older.versions)
        val pages = list(50, record.with("id", id).with("title", title).with("later", "field"))
        assertEquals(50, pages.size)
        assertEquals(title, pages.last().title)
        assertTrue(list(0).isEmpty())
        assertThrows(JsonReadException::class.java) { list(51) }
    }

    @Test
    fun escapedHtmlFitsOneFrameAndIsBoundedByUtf8Bytes() {
        fun read(html: String) = SessionMethods.page.result(result.with("html", html)).html
        for (bad in listOf("\u0000", "\b", "\u007f", "\u009f", "\ud800", "\udfff")) {
            assertThrows(JsonReadException::class.java) { read(bad) }
        }
        assertEquals("", read(""))
        val html = "\t\n\r\"\\é€🐋" + "\n".repeat(4194304 - 14)
        assertEquals(4194304, html.encodeToByteArray().size)
        assertEquals(html, read(html))
        assertThrows(JsonReadException::class.java) { read(html + "!") }
        val frame = encodeMessage(Reply.Success(1, result.with("html", html)))
        assertTrue(frame.size in 8388608..ProtocolLimits.MAX_FRAME_LENGTH)
    }
}
