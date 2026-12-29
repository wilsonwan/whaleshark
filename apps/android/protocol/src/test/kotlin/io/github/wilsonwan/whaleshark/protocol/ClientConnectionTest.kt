package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ClientConnectionTest {
    @Test
    fun acpSecretsStayOutOfErrorsAndText() = runTest {
        val server = FakeServer()
        server.accept()
        val request = addAcp("Orchid", "orchid", emptyList(), mapOf("TOKEN" to "privateValue"))
        assertTrue("privateValue" !in Request(0, request.method.name, request.params).toString())
        val call =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.call(request.method.name, request.params) }
            }
        server.send(
            """{"type":"reply","id":0,"error":{"code":"privateValue","message":"privateValue"}}"""
        )
        val failure =
            (call.await().exceptionOrNull() as CallException).failure as CallFailure.Server
        assertTrue("privateValue" !in failure.error.message)
        assertTrue("privateValue" !in failure.error.code)
    }

    private fun ended(server: FakeServer) =
        (server.connection.state.value as ConnectionState.Ended).end

    private fun assertProtocolError(server: FakeServer) {
        assertTrue("${server.connection.state.value}", ended(server) is ConnectionEnd.ProtocolError)
        assertEquals("bye", server.lastSent.string("type"))
        assertEquals("protocol_error", server.lastSent.string("reason"))
    }

    @Test
    fun openWritesThePreambleAndHello() {
        val server = FakeServer(appVersion = "2.3.4")
        server.open()
        val hello = server.sent.single()
        assertEquals("hello", hello.string("type"))
        assertEquals(1L, hello.getValue("protocol").jsonPrimitive.long)
        assertEquals(0, hello.getValue("features").jsonArray.size)
        assertEquals("whaleshark-android", hello.getValue("app").jsonObject.string("name"))
        assertEquals("2.3.4", hello.getValue("app").jsonObject.string("version"))
        assertEquals(ConnectionState.AwaitingHello, server.connection.state.value)
    }

    @Test
    fun anEqualMajorOpensTheConnection() {
        val server = FakeServer()
        server.accept(
            """{"type":"hello","protocol":1,"features":["future.flag"],"app":{"name":"whaleshark-server","version":"9.9.9"},"later":true}"""
        )
        assertEquals(
            ConnectionState.Open(
                Hello(1, listOf("future.flag"), AppInfo("whaleshark-server", "9.9.9")),
                emptyList(),
            ),
            server.connection.state.value,
        )
    }

    @Test
    fun aDifferentMajorSendsIncompatibleAndReportsTheServer() {
        val server = FakeServer()
        server.accept(
            """{"type":"hello","protocol":2,"features":[],"app":{"name":"whaleshark-server","version":"2.0.0"}}"""
        )
        assertEquals(
            ConnectionEnd.Incompatible(
                Hello(2, emptyList(), AppInfo("whaleshark-server", "2.0.0"))
            ),
            ended(server),
        )
        assertEquals("incompatible", server.lastSent.string("reason"))
    }

    @Test
    fun theFrameLimitIs64KibBeforeTheHello() {
        val server = FakeServer()
        server.open()
        server.receive(wirePreamble + header(70_000) + ByteArray(1000))
        assertEquals(
            ConnectionEnd.ProtocolError("a frame of 70000 bytes is over the limit of 65536 bytes"),
            ended(server),
        )
        assertProtocolError(server)
    }

    @Test
    fun theFrameLimitIs16MibAfterTheHello() {
        val server = FakeServer()
        server.accept()
        val padding =
            "x"
                .repeat(
                    ProtocolLimits.MAX_FRAME_LENGTH -
                        1 -
                        """{"type":"event","name":"n","data":{"p":""}}""".length
                )
        server.send("""{"type":"event","name":"n","data":{"p":"$padding"}}""")
        assertTrue(server.connection.state.value is ConnectionState.Open)
        server.receive(header(ProtocolLimits.MAX_FRAME_LENGTH + 1L))
        assertEquals(
            ConnectionEnd.ProtocolError(
                "a frame of 16777217 bytes is over the limit of 16777216 bytes"
            ),
            ended(server),
        )
    }

    @Test
    fun aFrameLengthOfZeroIsAProtocolError() {
        val server = FakeServer()
        server.accept()
        server.receive(header(0))
        assertEquals(ConnectionEnd.ProtocolError("a frame has a length of 0"), ended(server))
    }

    @Test
    fun aStreamWithoutThePreambleEndsWithoutABye() {
        val server = FakeServer()
        server.open()
        val written = server.bytesWritten
        server.receive("WHALESHARX\n".encodeToByteArray())
        assertEquals(ConnectionEnd.NoPreamble, ended(server))
        assertEquals(written, server.bytesWritten)
    }

    @Test
    fun aKnownMessageBeforeTheHelloIsAProtocolError() {
        val server = FakeServer()
        server.open()
        server.receive(
            wirePreamble + messageFrame("""{"type":"event","name":"directory.changed","data":{}}""")
        )
        assertEquals(
            ConnectionEnd.ProtocolError("a event message came before the server's hello"),
            ended(server),
        )
        assertProtocolError(server)
    }

    @Test
    fun anUnknownTypeBeforeTheHelloIsIgnored() {
        val server = FakeServer()
        server.open()
        server.receive(
            wirePreamble + messageFrame("""{"type":"future"}""") + messageFrame(SERVER_HELLO)
        )
        assertTrue(server.connection.state.value is ConnectionState.Open)
    }

    @Test
    fun aSecondHelloIsAProtocolError() {
        val server = FakeServer()
        server.accept()
        server.send(SERVER_HELLO)
        assertProtocolError(server)
    }

    @Test
    fun aHelloWithTooManyFeaturesOrATooLongNameIsAProtocolError() {
        val many = (1..300).joinToString(",", "[", "]") { "\"f$it\"" }
        val long = "[\"${"a".repeat(65)}\"]"
        for (features in listOf(many, long)) {
            val server = FakeServer()
            server.accept(
                """{"type":"hello","protocol":1,"features":$features,"app":{"name":"s","version":"1"}}"""
            )
            assertProtocolError(server)
        }
    }

    @Test
    fun aFeatureNameOf64CharactersOutsideTheBmpIsAccepted() {
        val server = FakeServer()
        val name = "𐀀".repeat(64)
        server.accept(
            """{"type":"hello","protocol":1,"features":["$name"],"app":{"name":"s","version":"1"}}"""
        )
        assertEquals(
            listOf(name),
            (server.connection.state.value as ConnectionState.Open).serverHello.features,
        )
    }

    @Test
    fun anInvalidMessageIsAProtocolError() {
        val server = FakeServer()
        server.accept()
        server.send("""{"type":"reply","id":1}""")
        assertProtocolError(server)
    }

    @Test
    fun aByeFromTheServerEndsWithItsReasonAndMessageCutTo500CodePoints() {
        val server = FakeServer()
        server.accept()
        val astral = "😀"
        server.send("""{"type":"bye","reason":"future_reason","message":"${astral.repeat(501)}"}""")
        assertEquals(ConnectionEnd.Bye("future_reason", astral.repeat(500)), ended(server))
        assertEquals(1, server.sent.size)
    }

    @Test
    fun anIncompatibleByeAfterTheHelloReportsTheServer() {
        val server = FakeServer()
        server.accept()
        server.send("""{"type":"bye","reason":"incompatible","message":"m"}""")
        assertEquals(
            ConnectionEnd.Incompatible(
                Hello(1, emptyList(), AppInfo("whaleshark-server", "1.0.0"))
            ),
            ended(server),
        )
    }

    @Test
    fun aRequestFromTheServerIsIgnored() {
        val server = FakeServer()
        server.accept()
        server.send("""{"type":"request","id":1,"method":"client.thing","params":{}}""")
        assertTrue(server.connection.state.value is ConnectionState.Open)
        assertEquals(1, server.sent.size)
    }

    @Test
    fun browserRequestsAndCancellationLeaveOrdinaryCallsAlone() = runTest {
        val server = FakeServer()
        server.accept(
            """{"type":"hello","protocol":1,"features":["clientRequests","browserActions","browserOpen"],"app":{"name":"server","version":"1"}}"""
        )
        assertTrue(server.sent.single().getValue("features").jsonArray.isEmpty())
        val call = async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("ping") }
        server.send(
            """{"type":"request","id":0,"method":"browser.read","params":{"session":"s","generation":"0123456789abcdef0123456789abcdef","part":"text","from":0}}""",
            """{"type":"request","id":1,"method":"browser.act","params":{"session":"s","generation":"0123456789abcdef0123456789abcdef","input":{"document":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","action":"reload"}}}""",
            """{"type":"request","id":2,"method":"browser.open","params":{"session":"s","generation":"0123456789abcdef0123456789abcdef","page":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","url":"http://localhost:5050/"}}""",
            """{"type":"event","name":"browser.release","data":{"session":"s","generation":"0123456789abcdef0123456789abcdef"}}""",
            """{"type":"event","name":"browser.cancel","data":{"id":0}}""",
            """{"type":"reply","id":0,"result":{}}""",
        )
        assertEquals(JsonObject(emptyMap()), call.await())
        assertEquals(2, server.sent.size)
    }

    @Test
    fun idsIncreaseFrom0AndAreNeverReused() = runTest {
        val server = FakeServer()
        server.accept()
        val first =
            List(2) {
                async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("m$it") }
            }
        server.send(
            """{"type":"reply","id":0,"result":{}}""",
            """{"type":"reply","id":1,"result":{}}""",
        )
        first.forEach { it.await() }
        val next = async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("m2") }
        assertEquals(
            listOf(0L, 1L, 2L),
            server.sent.drop(1).map { it.getValue("id").jsonPrimitive.long },
        )
        assertEquals(listOf("m0", "m1", "m2"), server.sent.drop(1).map { it.string("method") })
        next.cancel()
    }

    @Test
    fun repliesOutOfOrderReachTheirCalls() = runTest {
        val server = FakeServer()
        server.accept()
        val calls =
            List(3) {
                async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("m$it") }
            }
        server.send(
            """{"type":"reply","id":2,"result":{"n":2}}""",
            """{"type":"reply","id":0,"result":{"n":0}}""",
            """{"type":"reply","id":1,"result":{"n":1}}""",
        )
        assertEquals(
            (0..2).map { JsonObject(mapOf("n" to JsonPrimitive(it))) },
            calls.map { it.await() },
        )
    }

    @Test
    fun anErrorReplyFailsTheCallWithItsCode() = runTest {
        val server = FakeServer()
        server.accept()
        val call =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.call("m") }
            }
        server.send("""{"type":"reply","id":0,"error":{"code":"future_code","message":"m"}}""")
        assertEquals(
            CallFailure.Server(ReplyError("future_code", "m")),
            (call.await().exceptionOrNull() as CallException).failure,
        )
        assertTrue(server.connection.state.value is ConnectionState.Open)
    }

    @Test
    fun at256WaitingCallsTheNextFailsAtOnceAndSendsNothing() = runTest {
        val server = FakeServer()
        server.accept()
        val calls =
            List(256) {
                async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { server.connection.call("m") }
                }
            }
        val written = server.bytesWritten
        val refused =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.call("m") }
            }
        assertEquals(
            CallFailure.TooManyWaiting,
            (refused.await().exceptionOrNull() as CallException).failure,
        )
        assertEquals(written, server.bytesWritten)
        server.send("""{"type":"reply","id":0,"result":{}}""")
        assertEquals(JsonObject(emptyMap()), calls[0].await().getOrThrow())
        val next =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.call("m") }
            }
        assertEquals(256L, server.lastSent.getValue("id").jsonPrimitive.long)
        server.connection.close()
        (calls.drop(1) + next).forEach { it.await() }
    }

    @Test
    fun aCancelledCallIsDroppedAndItsLateReplyIgnored() = runTest {
        val server = FakeServer()
        server.accept()
        val cancelled =
            async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("slow") }
        cancelled.cancel()
        val calls =
            List(256) {
                async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { server.connection.call("m") }
                }
            }
        assertEquals(256, server.sent.count { it["method"] == JsonPrimitive("m") })
        server.send("""{"type":"reply","id":0,"result":{}}""")
        assertTrue(server.connection.state.value is ConnectionState.Open)
        assertTrue(calls.none { it.isCompleted })
        server.connection.close()
        calls.forEach { it.await() }
    }

    @Test
    fun aReplyToNoWaitingCallIsIgnored() {
        val server = FakeServer()
        server.accept()
        server.send("""{"type":"reply","id":77,"result":{}}""")
        assertTrue(server.connection.state.value is ConnectionState.Open)
    }

    @Test
    fun theEndFailsEveryWaitingCall() = runTest {
        val ends =
            listOf<Pair<(FakeServer) -> Unit, ConnectionEnd>>(
                { server: FakeServer -> server.connection.streamClosed() } to ConnectionEnd.Closed,
                { server: FakeServer -> server.connection.close() } to ConnectionEnd.Closed,
                { server: FakeServer ->
                    server.send("""{"type":"bye","reason":"stopping","message":"m"}""")
                } to ConnectionEnd.Bye("stopping", "m"),
                { server: FakeServer ->
                    server.send("[]")
                } to ConnectionEnd.ProtocolError("a message is not a JSON object"),
            )
        for ((end, expected) in ends) {
            val server = FakeServer()
            server.accept()
            val calls =
                List(3) {
                    async(start = CoroutineStart.UNDISPATCHED) {
                        runCatching { server.connection.call("m") }
                    }
                }
            end(server)
            for (call in calls) {
                assertEquals(
                    CallFailure.Ended(expected),
                    (call.await().exceptionOrNull() as CallException).failure,
                )
            }
            val late =
                runCatching { server.connection.call("m") }.exceptionOrNull() as CallException
            assertEquals(CallFailure.Ended(expected), late.failure)
        }
    }

    @Test
    fun aTypedResultThatFailsItsSchemaFailsOnlyThatCall() = runTest {
        val server = FakeServer()
        server.accept()
        val call =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.subscribeDirectory(null) }
            }
        assertEquals(JsonObject(emptyMap()), server.lastSent.getValue("params").jsonObject)
        server.send(
            """{"type":"reply","id":0,"result":{"epoch":"e","seq":1,"reset":"yes","entities":[]}}"""
        )
        assertEquals(
            CallFailure.Unreadable("directory.subscribe", "result.reset: expected a boolean"),
            (call.await().exceptionOrNull() as CallException).failure,
        )
        assertTrue(server.connection.state.value is ConnectionState.Open)
        val ping = async(start = CoroutineStart.UNDISPATCHED) { server.connection.ping() }
        server.send("""{"type":"reply","id":1,"result":{}}""")
        ping.await()
    }

    @Test
    fun subscribeDirectorySendsTheCursor() = runTest {
        val server = FakeServer()
        server.accept()
        val call =
            async(start = CoroutineStart.UNDISPATCHED) {
                server.connection.subscribeDirectory(Cursor("e", 4))
            }
        assertEquals(
            """{"cursor":{"epoch":"e","seq":4}}""",
            server.lastSent.getValue("params").toString(),
        )
        server.send(
            """{"type":"reply","id":0,"result":{"epoch":"e","seq":4,"reset":false,"entities":[]}}"""
        )
        assertEquals(DirectorySubscribeResult("e", 4, false, emptyList()), call.await())
    }

    @Test
    fun pingSendsAPingAndReturnsOnItsReply() = runTest {
        val server = FakeServer()
        server.accept()
        val call = async(start = CoroutineStart.UNDISPATCHED) { server.connection.ping() }
        assertEquals("ping", server.lastSent.string("method"))
        server.send("""{"type":"reply","id":0,"result":{"later":1}}""")
        call.await()
    }

    @Test
    fun knownEventsReachListenersInStreamOrder() {
        val server = FakeServer()
        server.accept()
        val seen = mutableListOf<Long>()
        server.connection.addEventListener {
            seen += (it as KnownEvent.DirectoryChanged).change.seq
        }
        server.send(
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":0,"seq":1,"entities":[]}}""",
            """{"type":"event","name":"future.event","data":{}}""",
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":1,"seq":2,"entities":[]}}""",
        )
        assertEquals(listOf(1L, 2L), seen)
    }

    @Test
    fun aKnownEventWithInvalidDataIsLeftOutAndTheConnectionStaysOpen() {
        val server = FakeServer()
        server.accept()
        val seen = mutableListOf<Long>()
        server.connection.addEventListener {
            if (it is KnownEvent.DirectoryChanged) seen += it.change.seq
        }
        server.send(
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":2,"seq":2,"entities":[]}}""",
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":2,"seq":3,"entities":[]}}""",
        )
        assertEquals(listOf(3L), seen)
        assertTrue(server.connection.state.value is ConnectionState.Open)
    }

    @Test
    fun nothingIsReadAfterTheEnd() {
        val server = FakeServer()
        server.accept()
        val seen = mutableListOf<KnownEvent>()
        server.connection.addEventListener { seen += it }
        server.send(
            """{"type":"bye","reason":"stopping","message":"m"}""",
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":0,"seq":1,"entities":[]}}""",
        )
        assertEquals(emptyList<KnownEvent>(), seen)
    }

    @Test
    fun bytesAfterTheEndAreDropped() {
        val server = FakeServer()
        server.accept()
        server.receive(
            messageFrame("""{"type":"bye","reason":"stopping","message":"m"}""") +
                ByteArray(1024 * 1024)
        )
        server.receive(ByteArray(1024 * 1024))
        assertEquals("bytes held after the end", 0L, server.connection.heldBytes)
    }
}
