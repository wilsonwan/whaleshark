package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExamplesTest {
    private val knownKinds =
        setOf(
            "webhooks",
            "machine",
            "project",
            "session",
            "schedule",
            "mission",
            "mission-thread",
            "settings",
            "favorites",
            "mcp",
        )

    private fun examples(table: JsonObject, name: String): JsonArray {
        val list = table.getValue(name).jsonArray
        assertTrue("$name has no examples", list.isNotEmpty())
        return list
    }

    private fun parse(json: JsonElement) = parseMessage(json.toString().encodeToByteArray())

    private fun typeOf(message: Message) =
        when (message) {
            is Hello -> "hello"
            is Request -> "request"
            is Reply -> "reply"
            is Event -> "event"
            is Bye -> "bye"
        }

    private fun knownEntityCount(entities: JsonElement) =
        entities.jsonArray
            .map { it.jsonObject }
            .filter {
                it.string("kind") in knownKinds &&
                    it.getValue("data").jsonObject["removed"] != JsonPrimitive(true)
            }
            .map { it.string("kind") to it.string("id") }
            .toSet()
            .size

    private fun cursorOf(json: JsonObject) =
        Cursor(json.string("epoch"), json.getValue("seq").jsonPrimitive.long)

    private suspend fun TestScope.applied(vararg messages: String): DirectorySnapshot {
        val server = FakeServer()
        server.accept()
        val store = DirectoryStore(server.connection, backgroundScope)
        val subscribe = async(start = CoroutineStart.UNDISPATCHED) { store.subscribe() }
        server.send(*messages)
        subscribe.await()
        testScheduler.runCurrent()
        assertTrue(
            "${server.connection.state.value}",
            server.connection.state.value is ConnectionState.Open,
        )
        return store.snapshot.value
    }

    @Test
    fun theMajorAndTheSessionStatesEqualTheExportedOnes() {
        assertEquals(
            PROTOCOL_MAJOR,
            ExportedExamples.root.getValue("protocolMajor").jsonPrimitive.int,
        )
        assertEquals(
            ExportedExamples.root.getValue("sessionStates").jsonArray.map {
                it.jsonPrimitive.content
            },
            SessionState.entries.map { it.wire },
        )
    }

    @Test
    fun streamFramesAreSkippedAndTheClientStillReadsTheNextMessage() {
        val frames =
            ExportedExamples.root.getValue("streamFrames").jsonArray.map { frame ->
                frame.jsonArray.map { it.jsonPrimitive.int.toByte() }.toByteArray()
            }
        assertEquals(listOf(3, 4), frames.map { it[4].toInt() })
        val hello =
            examples(ExportedExamples.table("messages"), "hello").single {
                JsonPrimitive("portForwardStreams") in it.jsonObject.getValue("features").jsonArray
            }
        val bytes = frames.first() + frames.last() + messageFrame(hello.toString())
        val decoder = FrameDecoder()
        decoder.push(wirePreamble + bytes)
        assertEquals(
            hello.toString(),
            (decoder.next() as DecodeResult.Message).body.decodeToString(),
        )
        assertEquals(null, decoder.next())
        val server = FakeServer()
        server.open()
        server.receive(wirePreamble + bytes)
        assertTrue(server.connection.state.value is ConnectionState.Open)
        assertTrue(
            JsonPrimitive("portForwardStreams") !in
                server.sent.single().getValue("features").jsonArray
        )
    }

    @Test
    fun settingsWithAndWithoutForwardingKeepTheirDefaults() {
        val settings =
            examples(ExportedExamples.table("events"), "directory.changed")
                .flatMap { it.jsonObject.getValue("entities").jsonArray }
                .map { it.jsonObject }
                .filter { it.string("kind") == "settings" }
        assertEquals(
            setOf(true, false),
            settings.map { "allowPortForwardStreams" in it.getValue("data").jsonObject }.toSet(),
        )
        for (entity in settings) {
            val result = """{"epoch":"e","seq":100,"reset":true,"entities":[$entity]}"""
            val fields =
                Fields(
                    kotlinx.serialization.json.Json.parseToJsonElement(result).jsonObject,
                    "result",
                )
            val data =
                readDirectorySubscribeResult(fields).entities.single().data as EntityData.Settings
            val expected = entity.getValue("data").jsonObject
            assertEquals(expected.string("defaultPermissionMode"), data.defaultPermissionMode)
            assertEquals(expected.string("defaultProjectTrust"), data.defaultProjectTrust.wire)
            assertEquals(
                expected["discoverSessionPorts"],
                data.discoverSessionPorts?.let { JsonPrimitive(it) },
            )
        }
    }

    @Test
    fun everyMessageReadsAsAValidMessageOfItsType() {
        val messages = ExportedExamples.table("messages")
        assertEquals(setOf("hello", "request", "reply", "event", "bye"), messages.keys)
        for (type in messages.keys) {
            for (example in examples(messages, type)) {
                val parsed = parse(example)
                assertTrue(
                    "$example gave $parsed",
                    parsed is ParsedMessage.Known && typeOf(parsed.message) == type,
                )
            }
        }
    }

    @Test
    fun everyMessageReadsBackEqualAfterEncoding() {
        val messages = ExportedExamples.table("messages")
        for (type in messages.keys) {
            for (example in examples(messages, type)) {
                val message = (parse(example) as ParsedMessage.Known).message
                val frame = encodeMessage(message)
                assertEquals(
                    ParsedMessage.Known(message),
                    parseMessage(frame.copyOfRange(5, frame.size)),
                )
            }
        }
    }

    @Test
    fun everyHelloPassesTheVersionCheck() {
        for (example in examples(ExportedExamples.table("messages"), "hello")) {
            assertTrue(
                "$example",
                compatible((parse(example) as ParsedMessage.Known).message as Hello),
            )
        }
    }

    @Test
    fun everySubscribeResultAppliesToAStore() = runTest {
        for (result in
            examples(
                ExportedExamples.table("methods").getValue("directory.subscribe").jsonObject,
                "result",
            )) {
            val json = result.jsonObject
            val snapshot = applied("""{"type":"reply","id":0,"result":$json}""")
            assertEquals("$json", cursorOf(json), snapshot.cursor)
            assertEquals(
                "$json",
                knownEntityCount(json.getValue("entities")),
                snapshot.entities.size,
            )
        }
    }

    @Test
    fun everyDirectoryChangeAppliesToAStoreThatHoldsItsPrevious() = runTest {
        for (data in examples(ExportedExamples.table("events"), "directory.changed")) {
            val json = data.jsonObject
            val epoch = json.string("epoch")
            val previous = json.getValue("previous")
            val snapshot =
                applied(
                    """{"type":"reply","id":0,"result":{"epoch":"$epoch","seq":$previous,"reset":true,"entities":[]}}""",
                    """{"type":"event","name":"directory.changed","data":$json}""",
                )
            assertEquals("$json", cursorOf(json), snapshot.cursor)
            assertEquals(
                "$json",
                knownEntityCount(json.getValue("entities")),
                snapshot.entities.size,
            )
        }
    }

    @Test
    fun everyMethodsParamsAndResultsReadAsJsonObjects() {
        for ((method, table) in ExportedExamples.table("methods")) {
            for (params in table.jsonObject.getValue("params").jsonArray) {
                assertEquals(
                    "Request(id=0, method=$method)",
                    Request(0, method, params).toString(),
                )
                assertEquals(
                    ParsedMessage.Known(Request(0, method, params.jsonObject)),
                    parse(
                        JsonObject(
                            mapOf(
                                "type" to JsonPrimitive("request"),
                                "id" to JsonPrimitive(0),
                                "method" to JsonPrimitive(method),
                                "params" to params,
                            )
                        )
                    ),
                )
            }
            for (result in examples(table.jsonObject, "result")) {
                assertEquals("Reply.Success(id=0)", Reply.Success(0, result.jsonObject).toString())
                assertEquals(
                    ParsedMessage.Known(Reply.Success(0, result.jsonObject)),
                    parse(
                        JsonObject(
                            mapOf(
                                "type" to JsonPrimitive("reply"),
                                "id" to JsonPrimitive(0),
                                "result" to result,
                            )
                        )
                    ),
                )
            }
        }
    }

    @Test
    fun everyEventsDataReadsAsAJsonObject() {
        for ((name, list) in ExportedExamples.table("events")) {
            for (data in list.jsonArray) {
                assertEquals(
                    ParsedMessage.Known(Event(name, data.jsonObject)),
                    parse(
                        JsonObject(
                            mapOf(
                                "type" to JsonPrimitive("event"),
                                "name" to JsonPrimitive(name),
                                "data" to data,
                            )
                        )
                    ),
                )
            }
        }
    }
}
