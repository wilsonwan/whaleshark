package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GrowthTest {
    private val server = FakeServer()

    private fun assertOpen() {
        assertTrue(
            "${server.connection.state.value}",
            server.connection.state.value is ConnectionState.Open,
        )
    }

    @Test
    fun anUnknownFeatureInTheServersHelloIsIgnored() {
        server.accept(
            """{"type":"hello","protocol":1,"features":["terminal.frames","dictation"],"app":{"name":"s","version":"1"}}"""
        )
        assertEquals(
            emptyList<String>(),
            (server.connection.state.value as ConnectionState.Open).features,
        )
    }

    @Test
    fun anUnknownTypeIsIgnored() {
        server.accept()
        server.send("""{"type":"notice","text":"hi"}""")
        assertOpen()
    }

    @Test
    fun aServerRequestWithParamsThatAreNotAnObjectIsIgnored() {
        server.accept()
        server.send(
            """{"type":"request","id":1,"method":"x","params":[1]}""",
            """{"type":"request","id":2,"method":"x","params":"text"}""",
        )
        assertOpen()
    }

    @Test
    fun anUnknownEventIsIgnored() {
        server.accept()
        server.send("""{"type":"event","name":"timeline.changed","data":{"session":"s"}}""")
        assertOpen()
    }

    @Test
    fun framesOfOtherKindsAreSkippedAndTheNextMessageRead() = runTest {
        server.accept()
        val call = async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("m") }
        server.receive(
            frame(0x02, byteArrayOf(0, 0, 0, 1) + ByteArray(1024 * 1024)) +
                frame(0x7f, ByteArray(10))
        )
        server.send("""{"type":"reply","id":0,"result":{}}""")
        assertEquals(JsonObject(emptyMap()), call.await())
        assertOpen()
    }

    @Test
    fun anUnknownMethodGetsTheServersFailureAndUnknownFieldsAreDropped() = runTest {
        server.accept()
        val unknown =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.call("future.method") }
            }
        server.send(
            """{"type":"reply","id":0,"error":{"code":"unknown_method","message":"m","hint":1},"trace":"t"}"""
        )
        assertEquals(
            CallFailure.Server(ReplyError(ErrorCodes.UNKNOWN_METHOD, "m")),
            (unknown.await().exceptionOrNull() as CallException).failure,
        )
        val raw =
            async(start = CoroutineStart.UNDISPATCHED) { server.connection.call("future.other") }
        server.send("""{"type":"reply","id":1,"result":{"later":[1,{"x":null}]},"extra":{}}""")
        assertEquals(JsonPrimitive(1), (raw.await()["later"] as JsonArray)[0])
        assertOpen()
    }

    @Test
    fun anUnknownErrorCodeIsAnOrdinaryFailure() = runTest {
        server.accept()
        val call =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { server.connection.call("m") }
            }
        server.send("""{"type":"reply","id":0,"error":{"code":"quota_exceeded","message":"m"}}""")
        assertEquals(
            CallFailure.Server(ReplyError("quota_exceeded", "m")),
            (call.await().exceptionOrNull() as CallException).failure,
        )
        assertOpen()
    }

    @Test
    fun anUnknownByeReasonIsAClosingWithItsMessage() {
        server.accept()
        server.send("""{"type":"bye","reason":"maintenance","message":"back soon"}""")
        assertEquals(
            ConnectionState.Ended(ConnectionEnd.Bye("maintenance", "back soon")),
            server.connection.state.value,
        )
    }

    @Test
    fun newerEntitiesAndValuesAreReadAsThePackageReadsThem() = runTest {
        server.accept()
        val store = DirectoryStore(server.connection, backgroundScope)
        val subscribe = async(start = CoroutineStart.UNDISPATCHED) { store.subscribe() }
        val session =
            """{"kind":"session","id":"s","seq":2,"later":1,"data":{"project":"p","agent":"fake","title":"t","state":"thinking","created":1,"lastActivity":1,"request":{"id":"r","kind":"vote","at":1,"seq":1,"later":2},"queue":{"count":21,"version":1},"color":"blue"}}"""
        val project =
            """{"kind":"project","id":"p","seq":1,"data":{"name":"p","path":"/p","trust":"partly"}}"""
        val worktree = """{"kind":"worktree","id":"w","seq":3,"data":{"branch":"main"}}"""
        server.send(
            """{"type":"reply","id":0,"result":{"epoch":"e","seq":3,"reset":true,"entities":[$project,$session,$worktree],"more":true}}"""
        )
        subscribe.await()
        val entities = store.snapshot.value.entities
        assertEquals(setOf(EntityKey("project", "p"), EntityKey("session", "s")), entities.keys)
        val data = entities.getValue(EntityKey("session", "s")).data as EntityData.Session
        assertEquals(SessionState.IDLE, data.state)
        assertEquals("vote", data.request?.kind)
        assertEquals(SessionQueue(21, 1), data.queue)
        assertEquals(
            ProjectTrust.ASK,
            (entities.getValue(EntityKey("project", "p")).data as EntityData.Project).trust,
        )

        server.send(
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":3,"seq":4,"entities":[${session.replace("\"seq\":2", "\"seq\":4").replace("\"count\":21", "\"count\":1000")}]}}"""
        )
        assertEquals(
            SessionQueue(1000, 1),
            (store.snapshot.value.entities.getValue(EntityKey("session", "s")).data
                    as EntityData.Session)
                .queue,
        )
        assertOpen()
    }
}
