package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GrownItemsTest {
    private fun reply(rev: Int, text: String, streaming: Boolean = true) = buildJsonObject {
        put("id", "reply")
        put("seq", 1)
        put("rev", rev)
        put("time", 1)
        put("kind", "agent")
        put("author", "Agent")
        put("model", JsonNull)
        put("text", text)
        put("streaming", streaming)
    }

    private fun command(rev: Int, output: String, status: String = "running") = buildJsonObject {
        put("id", "command")
        put("seq", 2)
        put("rev", rev)
        put("time", 1)
        put("kind", "tool")
        putJsonObject("tool") {
            put("kind", "command")
            put("command", "pnpm test")
            put("output", output)
            put("outputTruncated", false)
            put("exitCode", JsonNull)
        }
        put("status", status)
        put("duration", JsonNull)
    }

    private fun grown(item: JsonObject, after: Int, length: Int, dropped: Int = 0) =
        buildJsonObject {
            put("item", item)
            put("after", after)
            put("dropped", dropped)
            put("length", length)
        }

    private fun change(items: List<JsonObject>, vararg grown: JsonObject) =
        readTimelineChange(
            buildJsonObject {
                put("session", "s")
                put("epoch", "e")
                put("previous", 0)
                put("seq", 9)
                put("items", JsonArray(items))
                put("grown", JsonArray(grown.toList()))
            }
        )

    private fun read(vararg items: JsonObject) = change(items.toList()).items

    @Test
    fun addedTextMakesTheSameItemAsTheWholeVersion() {
        val start = "A \"quoted\"\nline \uD83D\uDC0B"
        val items = GrowingItems(read(reply(1, start), command(2, "ok 1\nok 2\n")))
        assertEquals(
            read(reply(3, "$start and more"), command(4, "ok 2\nok 3\n")),
            items.receive(
                change(
                    emptyList(),
                    grown(reply(3, " and more"), 1, start.length + 9),
                    grown(command(4, "ok 3\n"), 2, 10, dropped = 5),
                )
            ),
        )
        assertEquals(
            read(reply(5, "$start and more", streaming = false)),
            items.receive(change(emptyList(), grown(reply(5, "", false), 3, start.length + 9))),
        )
        assertNull(items.receive(change(emptyList(), grown(reply(6, "!"), 5, start.length + 10))))
    }

    @Test
    fun aChangeThatDoesNotFitChangesNothing() {
        val items = GrowingItems(read(reply(1, "Hello"), command(2, "ok")))
        for (misfit in
            listOf(
                grown(command(4, "!"), after = 1, length = 3),
                grown(command(4, "!"), after = 2, length = 4),
                grown(command(4, "!"), after = 2, length = 1, dropped = 3),
            )) assertNull(items.receive(change(emptyList(), grown(reply(3, " you"), 1, 9), misfit)))
        assertEquals(
            read(reply(3, "Hello you"), command(4, "whole")),
            items.receive(change(listOf(command(4, "whole")), grown(reply(3, " you"), 1, 9))),
        )
    }

    @Test
    fun anItemOfAnUnknownKindIsTaken() {
        val item = JsonObject(reply(2, "") + buildJsonObject { put("kind", "new") })
        assertEquals(
            read(item),
            GrowingItems().receive(change(emptyList(), grown(item, after = 1, length = 9))),
        )
    }

    @Test
    fun theExampleIsRead() {
        val example =
            ExportedExamples.table("events")
                .objects("timeline.changed")
                .map(::readTimelineChange)
                .single { it.grown.isNotEmpty() }
        assertEquals(listOf(57L, 60L), example.grown.map { it.after })
        assertEquals(118L, example.grown.first().length)
    }
}
