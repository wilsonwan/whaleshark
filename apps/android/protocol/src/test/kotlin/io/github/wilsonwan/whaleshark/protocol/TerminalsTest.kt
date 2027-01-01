package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.Json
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
    assertEquals(text("foreground"), read.foreground)
    assertEquals(text("shellWarning"), read.shellWarning)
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
        val saved = setFolderCommands("p", listOf(command), emptyList(), pages = false).params
        assertEquals("[]", saved["expectedCommands"].toString())
        assertEquals("[{\"name\":\"Build\",\"line\":\"make all\"}]", saved["commands"].toString())
        val target = FileTarget.Session("s")
        val size = TerminalSize(80, 24)
        assertNull(createTerminal(target, size).params["command"])
        assertEquals(command.json(), createTerminal(target, size, command).params["command"])
    }

    @Test
    fun worktreeApprovalIsSentOnlyToAnEditorThatSupportsIt() {
        val command = FolderCommand("Build", "make", setup = true)
        val previous = command.copy(setup = false)
        fun save(supported: Boolean) =
            setFolderCommands(
                    "p",
                    listOf(command),
                    listOf(previous),
                    pages = false,
                    setupSupported = supported,
                )
                .params
        assertEquals(
            """[{"name":"Build","line":"make","setup":true}]""",
            save(true)["commands"].toString(),
        )
        assertEquals(
            """[{"name":"Build","line":"make","setup":false}]""",
            save(true)["expectedCommands"].toString(),
        )
        assertEquals(save(false)["commands"], save(false)["expectedCommands"])
        val started = createTerminal(FileTarget.Session("s"), TerminalSize(80, 24), command)
        assertEquals(previous.json(), started.params["command"])
        assertThrows(IllegalArgumentException::class.java) {
            setFolderCommands(
                "p",
                listOf(command, command.copy(name = "Other")),
                emptyList(),
                false,
                true,
            )
        }
    }

    @Test
    fun cleanupGoesToNewServersOnlyAndNeverToTheTerminal() {
        val command = FolderCommand("Down", "make down", cleanup = true)
        val manual = command.copy(cleanup = false)
        fun save(supported: Boolean) =
            setFolderCommands(
                    "p",
                    listOf(command),
                    listOf(manual),
                    pages = false,
                    cleanupSupported = supported,
                )
                .params
        assertEquals(
            """[{"name":"Down","line":"make down","cleanup":true}]""",
            save(true)["commands"].toString(),
        )
        assertEquals(
            """[{"name":"Down","line":"make down","cleanup":false}]""",
            save(true)["expectedCommands"].toString(),
        )
        assertEquals(save(false)["commands"], save(false)["expectedCommands"])
        val started = createTerminal(FileTarget.Session("s"), TerminalSize(80, 24), command)
        assertEquals(manual.json(), started.params["command"])
        assertThrows(IllegalArgumentException::class.java) {
            setFolderCommands(
                "p",
                listOf(command, command.copy(name = "Other")),
                emptyList(),
                pages = false,
                cleanupSupported = true,
            )
        }
    }

    private val page = "http://localhost:5173/admin"

    @Test
    fun oldCommandsAreManualAndOnlyOneCanBeApproved() {
        fun read(commands: String) =
            readProject(
                    Fields(
                        Json.parseToJsonElement(
                                """{"name":"demo","path":"/demo","commands":[$commands]}"""
                            )
                            .jsonObject,
                        "folder",
                    )
                )
                .commands
        val build = """{"name":"Build","line":"make","setup":true}"""
        val dev = """{"name":"Dev","line":"make dev"}"""
        assertEquals(
            listOf(FolderCommand("Build", "make", setup = true), FolderCommand("Dev", "make dev")),
            read("$build,$dev"),
        )
        val clean = """{"name":"Down","line":"make down","cleanup":true}"""
        assertEquals(true, read(clean)?.single()?.cleanup)
        assertThrows(JsonReadException::class.java) { read("$clean,$clean") }
        val waiting = """{"name":"Build","line":"make","setup":true,"waitForSetup":true}"""
        assertEquals(true, read(waiting)?.single()?.waitForSetup)
        assertThrows(JsonReadException::class.java) {
            read("""{"name":"Build","line":"make","waitForSetup":true}""")
        }
        val other = """{"name":"Extra","line":"make extra","setup":true}"""
        assertThrows(JsonReadException::class.java) { read("$build,$other") }
    }

    @Test
    fun thePageOfACommandIsSavedAndNeverSentToATerminal() {
        val dev = FolderCommand("Dev", "make dev", page)
        val saved = setFolderCommands("p", listOf(dev), listOf(dev.copy(page = null)), pages = true)
        assertEquals(
            """[{"name":"Dev","line":"make dev","page":"$page"}]""",
            saved.params["commands"].toString(),
        )
        assertEquals(
            """[{"name":"Dev","line":"make dev","page":null}]""",
            saved.params["expectedCommands"].toString(),
        )
        val withoutPages = """{"name":"Dev","line":"make dev"}"""
        assertEquals(
            "[$withoutPages]",
            setFolderCommands("p", listOf(dev), listOf(dev), pages = false)
                .params["expectedCommands"]
                .toString(),
        )
        val started = createTerminal(FileTarget.Session("s"), TerminalSize(80, 24), dev)
        assertEquals(withoutPages, started.params["command"].toString())
    }

    @Test
    fun aPageThatCannotBeReadLeavesTheCommand() {
        fun read(page: String): FolderCommand {
            val command = """{"name":"Dev","line":"make dev"$page}"""
            val data = """{"name":"shop","path":"/shop","commands":[$command]}"""
            return readProject(Fields(Json.parseToJsonElement(data).jsonObject, ""))
                .commands!!
                .single()
        }
        val dev = FolderCommand("Dev", "make dev")
        assertEquals(dev, read(""))
        assertEquals(dev.copy(page = page), read(""","page":"$page""""))
        for (value in
            listOf(
                "null",
                "5173",
                "true",
                "{}",
                "[]",
                "\"\"",
                "\"5173\"",
                "\"http://example.com/\"",
                "\"http://localhost:0/\"",
                "\"http://localhost:5173/a b\"",
                "\"http://me@localhost:5173/\"",
                "\"ftp://localhost/\"",
                "\"$page/${"a".repeat(2048)}\"",
            )) assertEquals(value, dev, read(""","page":$value"""))
    }

    @Test
    fun whatAPersonTypesBecomesAFullAddress() {
        for ((typed, address) in
            listOf(
                "5173" to "http://localhost:5173/",
                " localhost:5173 " to "http://localhost:5173/",
                "localhost" to "http://localhost/",
                "localhost:3000/admin" to "http://localhost:3000/admin",
                "0.0.0.0:3000" to "http://localhost:3000/",
                "127.0.0.1:3000?a=1#b" to "http://127.0.0.1:3000/?a=1#b",
                "HTTP://[::1]:8080/A" to "http://[::1]:8080/A",
                "https://LocalHost:8443/é" to "https://localhost:8443/%C3%A9",
            )) assertEquals(address, readCommandPage(typed))
        for (typed in
            listOf(
                "",
                "0",
                "65536",
                "123456",
                "localhost:",
                "localhost:70000",
                "example.com",
                "http://192.168.1.4:3000",
                "localhost.example.com:80",
                "me:secret@localhost:3000",
                "localhost:3000/a b",
                "localhost:3000\\a",
                "localhost:3000/\u0007",
                "file:///etc/hosts",
                "5173/" + "a".repeat(2048),
            )) assertNull(typed, readCommandPage(typed))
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
    fun terminalPagesKeepTheirTransferAndAddress() {
        val name = "terminals.openPage"
        val data = events.objects(name).single()
        fun read(row: JsonObject) = readTerminalPage(Event(name, row))
        assertNull(readTerminalChange(Event(name, data)))
        assertEquals(
            TerminalPage("t-4f2a9c1e", 1, "http://localhost:4321/sign-in?from=terminal#continue"),
            read(data),
        )
        for (url in
            listOf(
                "http://localhost:4321/?q=a|b",
                "http://localhost:4321/#/x?y={z}",
                "http://localhost:4321/#a#b",
                "http://dev_box:3000/",
                "http://%6cocalhost:4321/",
                "https://münchen.de/",
            )) assertEquals(url, read(data.with("url", url))?.url)
        val prefix = "https://[::1]/"
        val full = prefix + "🐋".repeat(2048 - prefix.length)
        assertEquals(full, read(data.with("url", full))?.url)
        val invalid =
            listOf(
                full + "a",
                "file:///a",
                "https://me@host",
                "http://host:0",
                "http://dev_box:abc/",
                "https://münchen.de:65536/",
                "http://[bad]/",
                "http://bad|host/",
                "http://bad%40host/",
                "https://user@dev_box/",
                "http://host:80:90/",
                "https://host:65536",
                "http://host:",
                "http:///a",
                "http://host/a b",
                "http://host/\u0085",
                "http://host/%GG",
                "http://host/\\a",
            )
        for (url in invalid) assertThrows(JsonReadException::class.java) {
            read(data.with("url", url))
        }
        assertThrows(JsonReadException::class.java) {
            read(data.with("transfer", JsonPrimitive(0)))
        }
        assertThrows(JsonReadException::class.java) { read(data.with("terminal", "a/b")) }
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
    fun aShellWarningSurvivesTerminalChanges() {
        val original = events.objects("terminals.changed").first().getValue("terminal").jsonObject
        val warning = "Git Bash is no longer installed. Using Automatic (PowerShell 7)."
        val terminal = JsonObject(original + ("shellWarning" to JsonPrimitive(warning)))
        val data = JsonObject(mapOf("terminal" to terminal))
        val change = readTerminalChange(Event("terminals.changed", data))
        compareTerminal(terminal, (change as TerminalChange.Changed).terminal)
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
