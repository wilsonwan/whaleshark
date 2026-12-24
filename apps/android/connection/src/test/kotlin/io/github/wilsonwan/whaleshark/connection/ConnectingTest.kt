package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.Request
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ConnectingTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var fixture: AttachFixture

    @Before
    fun makeFixture() {
        fixture = AttachFixture(temporary)
    }

    @After fun stop() = fixture.close()

    private fun phoneTest(body: suspend TestScope.(FakePhone) -> Unit) = runTest {
        val phone = FakePhone(this, fixture)
        body(phone)
        phone.end()
    }

    private fun ScriptedServer.takesTheRecord() {
        greeting = (greeting as Hello).copy(features = listOf(AppRecord.FEATURE))
        answer = {
            if (it.method == "record.add") Reply.Success(it.id, JsonObject(emptyMap()))
            else answerFromExamples(it)
        }
    }

    private val ScriptedServer.added: List<JsonObject>
        get() =
            requests
                .filter { it.method == "record.add" }
                .flatMap { it.params.jsonObject.getValue("entries").jsonArray }
                .map { it.jsonObject }

    private fun JsonObject.word(name: String) = this[name]?.jsonPrimitive?.contentOrNull

    private fun brief(entries: List<JsonObject>) = entries.map {
        listOfNotNull(it.word("operation"), it.word("step"), it.word("error")).joinToString(" ")
    }

    @Test
    fun aFailedConnectionIsHandedOverWithTheNextOne() = phoneTest { phone ->
        phone.server.takesTheRecord()
        val machine = phone.machine()
        machine.start()
        phone.attemptNow().end(AttachResult.Unreachable(FakePhone.HOME, UnreachableKind.TimeOut))
        phone.settle()
        phone.connected(machine)
        phone.settle()
        assertEquals(
            listOf(
                "app_step reach timeout",
                "app_connect timeout",
                "app_step reach",
                "app_step hello",
                "app_connect",
            ),
            brief(phone.server.added),
        )
        val (hello, connect) = phone.server.added.takeLast(2)
        assertEquals(connect.word("trace"), hello.word("trace"))
        assertEquals(connect.word("span"), hello.word("parent"))
    }

    @Test
    fun whatTheServerDidNotAnswerIsHandedOverAgain() = phoneTest { phone ->
        phone.server.takesTheRecord()
        val answers = phone.server.answer
        phone.server.answer = { request: Request ->
            if (request.method == "record.add") null else answers(request)
        }
        val machine = phone.machine()
        phone.connected(machine)
        phone.settle()
        assertEquals(3, phone.server.added.size)
        phone.server.answer = answers
        phone.links.last().stdout.close()
        machine.reaches<MachineState.Reconnecting>()
        phone.connected(machine)
        phone.settle()
        val all = phone.server.added
        assertEquals(all.take(3), all.drop(3).take(3))
        assertEquals(9, all.size)
    }

    @Test
    fun anOlderServerGetsNoMeasures() = phoneTest { phone ->
        phone.connected(phone.machine())
        delay(1.seconds)
        assertTrue(phone.server.added.isEmpty())
    }

    @Test
    fun overSshEachStepIsMeasured() =
        runBlocking<Unit> {
            val server = ScriptedServer().apply { takesTheRecord() }
            val ssh = TestSshServer(auth = ServerAuth(none = true), behaviour = server.behind())
            fixture.pin(ssh)
            try {
                withTimeout(20.seconds) {
                    val machine =
                        MachineConnection(
                            fixture.entry(ssh.address),
                            fixture.parts(),
                            fixture.scope,
                        )
                    machine.start()
                    machine.reaches<MachineState.Connected>()
                    while (server.added.isEmpty()) delay(10)
                }
            } finally {
                fixture.close()
                ssh.close()
            }
            assertEquals(
                listOf("reach", "sign_in", "attach", "hello").map { "app_step $it" } +
                    "app_connect",
                brief(server.added),
            )
        }
}
