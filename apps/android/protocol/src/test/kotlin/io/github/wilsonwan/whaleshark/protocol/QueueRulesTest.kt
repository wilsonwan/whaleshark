package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class QueueRulesTest {
    private val file = buildJsonObject {
        put("id", "F")
        put("name", "a")
        put("kind", "file")
        put("size", 0)
        put("mediaType", JsonNull)
        put("future", true)
    }
    private val entry = buildJsonObject {
        put("id", "-")
        put("kind", "x")
        put("at", 0)
        put("text", "🌊")
        put("future", true)
    }

    private fun JsonObject.attached(vararg files: JsonObject) =
        with("attachments", JsonArray(files.toList()))

    private fun result(entries: List<JsonObject>) = buildJsonObject {
        put("entries", JsonArray(entries))
    }

    private fun read(row: JsonObject) = SessionMethods.queue.result(result(listOf(row))).single()

    private fun invalid(row: JsonObject) {
        assertThrows(JsonReadException::class.java) { read(row) }
    }

    @Test
    fun readsBeyondTodaysQueueAndSendLimits() {
        val kind = "🌊".repeat(64)
        val row =
            entry
                .with("kind", kind)
                .with("at", JsonPrimitive(MAX_SAFE_INTEGER))
                .with("attachments", JsonArray(List(101) { file.with("id", "$it") }))
        val entries = SessionMethods.queue.result(result(List(21) { row.with("id", "e$it") }))
        assertEquals(List(21) { "e$it" }, entries.map { it.id })
        assertEquals(kind, entries.last().kind)
        assertEquals(MAX_SAFE_INTEGER, entries.last().at)
        assertEquals(101, entries.last().attachments.size)
        assertFalse(validAttachments(entries.last().attachments))
        invalid(row.with("kind", kind + "x"))
        invalid(row.with("kind", ""))
        for (n in listOf(-1L, MAX_SAFE_INTEGER + 1)) {
            invalid(entry.with("at", JsonPrimitive(n)))
            invalid(entry.attached(file.with("size", JsonPrimitive(n))))
        }
        val text = "🌊".repeat(100000)
        assertEquals(text, read(entry.with("text", text)).text)
        invalid(entry.with("text", text + "x").attached(file))
        for (blank in listOf("", " \ufeff\n")) {
            invalid(entry.with("text", blank))
            invalid(entry.with("text", blank).attached())
            assertEquals(blank, read(entry.with("text", blank).attached(file)).text)
        }
    }

    @Test
    fun queueAndAttachmentIdsHaveTheSameAlphabetOnReadsAndWrites() {
        for (id in listOf("a", "0-Zb".repeat(16))) {
            assertEquals(id, read(entry.with("id", id)).id)
            assertEquals(id, read(entry.attached(file.with("id", id))).attachments.single().id)
            assertEquals(id, unqueueMessage("s", id).params.str("entry"))
            assertEquals(
                JsonArray(listOf(JsonPrimitive(id))),
                sendMessage("s", "", attachments = listOf(id)).params["attachments"],
            )
        }
        for (id in listOf("", "a".repeat(65), "a_b", "é", "a\n", "/")) {
            invalid(entry.with("id", id))
            invalid(entry.attached(file.with("id", id)))
            assertThrows(IllegalArgumentException::class.java) { unqueueMessage("s", id) }
            assertThrows(IllegalArgumentException::class.java) {
                sendMessage("s", "x", attachments = listOf(id))
            }
        }
        for (ids in listOf(listOf("a", "a"), List(101) { "$it" }, emptyList())) {
            assertThrows(IllegalArgumentException::class.java) {
                sendMessage("s", " ", attachments = ids)
            }
        }
    }

    @Test
    fun aMessageSaysWhetherItBeginsATurn() {
        val user = itemExamples.first { it.str("kind") == "user" && "turn" !in it }
        fun begins(item: JsonObject) = (item.item().content as ItemContent.User).startsTurn
        assertFalse(begins(user))
        val turn = buildJsonObject {
            put("model", "large")
            put("effort", JsonNull)
        }
        assertTrue(begins(user.with("turn", turn)))
        fun turn(value: JsonElement) =
            (user.with("turn", value).item().content as ItemContent.User).turn
        assertNull((user.item().content as ItemContent.User).turn)
        assertEquals(TurnModel("large", null), turn(turn))
        assertEquals(
            TurnModel(null, "high"),
            turn(turn.with("model", JsonNull).with("effort", "high")),
        )
        assertNull(turn(JsonPrimitive("large")))
        assertNull(turn(turn.with("effort", JsonPrimitive(3))))
        assertNull(turn(JsonObject(turn - "model")))
        assertNull(turn(JsonObject(turn - "effort")))
    }

    @Test
    fun anAnswerKeepsItsWordsEvenWithoutAReadableModel() {
        val agent = itemExamples.first { it.str("kind") == "agent" }
        fun read(item: JsonObject) = item.item().content as ItemContent.Agent
        val named = read(agent.with("model", "Large"))
        assertEquals("Large", named.model)
        val unknown = named.copy(model = null)
        assertEquals(unknown, read(JsonObject(agent - "model")))
        assertEquals(unknown, read(agent.with("model", JsonNull)))
        assertEquals(unknown, read(agent.with("model", JsonPrimitive(5))))
    }

    @Test
    fun aCorrectionCanContinueATurnWithoutItsSettings() {
        val user = itemExamples.first { it.str("kind") == "user" && "turn" !in it }
        val original = user.item().content as ItemContent.User
        val correction = user.with("continuesTurn", JsonPrimitive(true)).item()
        assertFalse(original.continuesTurn)
        assertEquals(original.copy(continuesTurn = true), correction.content)
    }

    @Test
    fun attachmentMetadataIsSharedWithTimelineRevisions() {
        val user = itemExamples.first { it.str("kind") == "user" }.with("text", "")
        val name = "🌊".repeat(255)
        for (mime in listOf("png", "jpeg", "gif", "webp")) {
            val image =
                file
                    .with("name", name)
                    .with("kind", "image")
                    .with("mediaType", "image/$mime")
                    .with("size", JsonPrimitive(MAX_SAFE_INTEGER))
            val expected =
                Attachment("F", AttachmentKind.IMAGE, name, MAX_SAFE_INTEGER, "image/$mime")
            assertEquals(expected, read(entry.attached(image)).attachments.single())
            assertEquals(
                ItemContent.User("", listOf(expected)),
                user.attached(image).item().content,
            )
        }
        for (bad in
            listOf(
                file.with("name", ""),
                file.with("name", name + "a"),
                file.with("kind", "link"),
                file.with("mediaType", "image/svg"),
                JsonObject(file - "mediaType"),
            )) {
            invalid(entry.attached(bad))
            assertEquals(ItemContent.Unknown, user.attached(bad).item().content)
        }
        invalid(entry.with("attachments", JsonNull))
        assertEquals(ItemContent.User(""), user.item().content)
    }

    @Test
    fun outgoingSizesAndTotals() {
        val mib = 1024L * 1024
        val image = Attachment("I", AttachmentKind.IMAGE, "name", 10 * mib, "image/png")
        val doc = Attachment("D", AttachmentKind.FILE, "name", 50 * mib, null)
        for (one in listOf(image, doc)) {
            assertTrue(validAttachments(listOf(one)))
            assertFalse(validAttachments(listOf(one.copy(size = one.size + 1))))
            assertFalse(validAttachments(listOf(one.copy(size = -1))))
        }
        val hundred = List(100) { image.copy(id = "$it", size = mib) }
        assertTrue(validAttachments(hundred))
        assertFalse(validAttachments(hundred + doc.copy(size = 0)))
        assertFalse(validAttachments(listOf(image, image)))
        assertFalse(validAttachments(listOf(image.copy(id = "?"))))
        assertFalse(validAttachments(hundred, legacyAttachments))
        val pair = listOf(doc, doc.copy(id = "B"))
        assertTrue(validAttachments(pair + doc.copy(id = "C", size = 0)))
        assertFalse(validAttachments(pair + doc.copy(id = "C", size = 1)))
    }

    @Test
    fun largestEncodingsFit() {
        val text = "\u0000".repeat(100000)
        val ids = List(10) { "a".repeat(63) + "$it" }
        val call = sendMessage("\u0000".repeat(200), text, Delivery.QUEUE, ids)
        val sendSize = encodeMessage(Request(MAX_SAFE_INTEGER, call.method.name, call.params)).size
        assertTrue(sendSize in 600000 until 640 * 1024)
        val files = ids.map {
            file
                .with("id", it)
                .with("name", "\u0000".repeat(255))
                .with("size", JsonPrimitive(5242880))
                .with("kind", "image")
                .with("mediaType", "image/webp")
        }
        val row =
            entry
                .with("text", text)
                .with("kind", "\u0000".repeat(64))
                .with("at", JsonPrimitive(MAX_SAFE_INTEGER))
                .with("attachments", JsonArray(files))
        val reply = result(List(20) { row.with("id", "$it".padStart(64, 'a')) })
        val bytes = encodeMessage(Reply.Success(MAX_SAFE_INTEGER, reply))
        assertTrue(bytes.size in 12000000 until 13 * 1024 * 1024)
        val parsed =
            (parseMessage(bytes.copyOfRange(5, bytes.size)) as ParsedMessage.Known).message
                as Reply.Success
        assertEquals(20, SessionMethods.queue.result(parsed.result).size)
    }
}
