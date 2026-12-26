package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

internal fun compareTerminal(raw: JsonObject, read: TerminalRecord) {
    fun text(key: String) = raw[key]?.jsonPrimitive?.contentOrNull
    fun number(key: String) = raw.getValue(key).jsonPrimitive.content.toLong()
    assertEquals(text("id"), read.id)
    assertEquals(
        raw.getValue("target").jsonObject["session"]?.jsonPrimitive?.content,
        read.session,
    )
    assertEquals(text("name"), read.name)
    assertEquals(raw["command"]?.jsonObject?.get("line")?.jsonPrimitive?.content, read.commandLine)
    assertEquals(text("title"), read.title)
    assertEquals(text("job"), read.job)
    assertEquals(text("startedBy") == "agent", read.byAgent)
    assertEquals(number("cols"), read.size.cols.toLong())
    assertEquals(number("rows"), read.size.rows.toLong())
    assertEquals(text("state"), read.state.name.lowercase())
    val exit = raw["exit"]?.jsonObject
    assertEquals(exit?.get("code")?.jsonPrimitive?.longOrNull, read.exit?.code)
    assertEquals(exit?.get("signal")?.jsonPrimitive?.contentOrNull, read.exit?.signal)
    assertEquals(number("createdAt"), read.createdAt)
}

class TerminalsTest {
    @Test
    fun savedCommandGoesToItsSessionExactlyAsChosen() {
        val command = FolderCommand("Build", "make all")
        val saved = setFolderCommands("p", listOf(command), emptyList()).params
        assertEquals("[]", saved["expectedCommands"].toString())
        assertEquals("[{\"name\":\"Build\",\"line\":\"make all\"}]", saved["commands"].toString())
        val target = FileTarget.Session("s")
        val size = TerminalSize(80, 24)
        assertNull(createTerminal(target, size).params["command"])
        assertEquals(command.json(), createTerminal(target, size, command).params["command"])
    }

    private val events = ExportedExamples.table("events")

    private fun output(transfer: Long, text: String) =
        frame(DATA_KIND, header(transfer) + text.encodeToByteArray())

    private fun resync(transfer: Long, size: Int) =
        """{"type":"event","name":"terminals.resync","data":{"transfer":$transfer,"offset":0,"snapshotBytes":$size}}"""

    private fun FakeServer.printed() = buildList {
        connection.addOutputListener { output ->
            add(
                when (output) {
                    is TerminalOutput.Bytes ->
                        "${output.transfer}: ${output.bytes.decodeToString()}"
                    is TerminalOutput.Snapshot -> "${output.transfer}: snapshot ${output.size}"
                    TerminalOutput.Unreadable -> "unreadable"
                }
            )
        }
        accept()
        receive(output(7, "one") + messageFrame(resync(7, 3)) + output(MAX_TRANSFER, "two"))
        send("""{"type":"event","name":"terminals.resync","data":{"transfer":7}}""")
    }

    @Test
    fun outputAndNewSnapshotsArriveInOrder() {
        val server = FakeServer()
        assertEquals(
            listOf("7: one", "7: snapshot 3", "$MAX_TRANSFER: two", "unreadable"),
            server.printed(),
        )
        assertTrue(server.connection.state.value is ConnectionState.Open)
    }

    @Test
    fun anInvalidDataFrameEndsTheConnectionOnceOutputIsRead() {
        for (body in
            listOf(
                byteArrayOf(0, 0, 0),
                header(7),
                header(0) + byteArrayOf(1),
                header(7) + ByteArray(ProtocolLimits.MAX_DATA_BYTES + 1),
            )) {
            val unread = FakeServer().apply { accept() }
            unread.receive(frame(DATA_KIND, body))
            assertTrue(unread.connection.state.value is ConnectionState.Open)
            val server = FakeServer()
            server.connection.addOutputListener {}
            server.accept()
            server.receive(frame(DATA_KIND, body))
            assertEquals(
                ConnectionState.Ended(ConnectionEnd.ProtocolError("a data frame is invalid")),
                server.connection.state.value,
            )
        }
    }

    @Test
    fun eventsTellWhatChanged() {
        for (data in events.objects("terminals.changed")) {
            val change = readTerminalChange(Event("terminals.changed", data))
            compareTerminal(
                data.getValue("terminal").jsonObject,
                (change as TerminalChange.Changed).terminal,
            )
        }
        for (data in events.objects("terminals.removed")) assertEquals(
            TerminalChange.Removed(data.string("terminal")),
            readTerminalChange(Event("terminals.removed", data)),
        )
        for (data in events.objects("terminals.resync")) assertNull(
            readTerminalChange(Event("terminals.resync", data))
        )
        assertNull(readTerminalChange(Event("later", JsonObject(emptyMap()))))
    }

    @Test
    fun anEndIsThereExactlyWhenTheShellExited() {
        val running =
            events
                .objects("terminals.changed")
                .map { it.getValue("terminal").jsonObject }
                .first { it.string("state") == "running" }
        val exit = JsonObject(mapOf("code" to JsonPrimitive(0), "signal" to JsonNull))
        for (wrong in
            listOf(
                running + ("exit" to exit),
                running + ("state" to JsonPrimitive("exited")),
                running + ("cols" to JsonPrimitive(TerminalSize.COLS.last + 1)),
            )) assertThrows(JsonReadException::class.java) {
            readTerminalChange(
                Event("terminals.changed", JsonObject(mapOf("terminal" to JsonObject(wrong))))
            )
        }
    }

    @Test
    fun inputIsCountedInBytesAndHoldsWholeCharacters() {
        assertTrue(validTerminalInput("\u0003"))
        assertTrue(validTerminalInput("é".repeat(MAX_TERMINAL_INPUT_BYTES / 2)))
        assertFalse(validTerminalInput("é".repeat(MAX_TERMINAL_INPUT_BYTES / 2) + "a"))
        assertTrue(validTerminalInput("😀"))
        assertFalse(validTerminalInput("😀".take(1)))
        assertFalse(validTerminalInput(""))
    }

    @Test
    fun aSizeIsFittedToWhatTheServerTakes() {
        assertEquals(TerminalSize(20, 5), TerminalSize(3, 0).fitting())
        assertEquals(TerminalSize(400, 200), TerminalSize(900, 900).fitting())
        assertThrows(IllegalArgumentException::class.java) {
            resizeTerminal("t1", TerminalSize(3, 24))
        }
    }

    @Test
    fun aDataFrameThatIsReadKeepsItsBytes() {
        val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH).apply { readsData = true }
        val body = header(9) + ByteArray(300) { it.toByte() }
        decoder.push(wirePreamble + frame(DATA_KIND, body) + messageFrame("{}"))
        assertArrayEquals(body, (decoder.next() as DecodeResult.Data).body)
        assertTrue(decoder.next() is DecodeResult.Message)
        assertNull(decoder.next())
    }
}
