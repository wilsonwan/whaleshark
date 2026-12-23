package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.protocol.Request
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MachineCallsTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var fixture: AttachFixture
    private val params = JsonObject(mapOf("path" to JsonPrimitive("/home/ada")))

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

    @Test
    fun aCallReturnsTheReplysResultOrThrowsItsError() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.server.answer = { Reply.Success(it.id, params) }
        assertEquals(params, machine.call("test.echo", params))
        val sent = phone.server.requests.last()
        assertEquals("test.echo" to params, sent.method to sent.params)
        val error = ReplyError(ErrorCodes.NOT_FOUND, "No such folder")
        phone.server.answer = { Reply.Failure(it.id, error) }
        val failure = thrown<CallException> { machine.call("test.echo", params) }
        assertEquals(CallFailure.Server(error), failure.failure)
    }

    @Test
    fun aCallBoundToAnEarlierConnectionNeverReachesItsReplacement() = phoneTest { phone ->
        val machine = phone.machine()
        val first = phone.connected(machine)
        phone.links.last().stdout.close()
        machine.reaches<MachineState.Reconnecting>()
        val current = phone.connected(machine)
        val before = phone.server.requests.size
        thrown<NotConnectedException> { machine.call("test.echo", params, first) }
        assertEquals(before, phone.server.requests.size)
        phone.server.answer = { Reply.Success(it.id, params) }
        assertEquals(params, machine.call("test.echo", params, current))
    }

    @Test
    fun uploadsKeepTheirConnectionWhileWaitingForAFreeSlot() = phoneTest { phone ->
        val machine = phone.machine()
        val first = phone.connected(machine)
        val started = mutableListOf<String>()
        phone.server.answer = { null }
        fun sent() = phone.server.requests.count { it.method == "attachments.upload" }
        fun submit(name: String) =
            async(start = CoroutineStart.UNDISPATCHED) {
                runCatching {
                    machine.upload(
                        first,
                        Upload(name, 0, { byteArrayOf().inputStream() }) {
                            started.add(name)
                        },
                    )
                }
            }
        val a = submit("a")
        val b = submit("b")
        val c = submit("c")
        val d = submit("d")
        phone.settle()
        assertEquals(2, sent())
        assertEquals(listOf("a", "b"), started)
        c.cancelAndJoin()
        a.cancelAndJoin()
        phone.settle()
        assertEquals(3, sent())
        assertEquals(listOf("a", "b", "d"), started)
        val waiting = submit("waiting")
        phone.links.last().stdout.close()
        machine.reaches<MachineState.Reconnecting>()
        phone.settle()
        assertTrue(b.isCompleted && d.isCompleted && waiting.isCompleted)
        assertTrue(b.await().isFailure)
        assertTrue(d.await().isFailure)
        assertTrue(waiting.await().isFailure)
        phone.server.answer = phone.server::answerFromExamples
        phone.connected(machine)
        val stale = submit("stale")
        assertTrue(stale.await().exceptionOrNull() is NotConnectedException)
        assertEquals(listOf("a", "b", "d"), started)
    }

    @Test
    fun aCallWithoutAConnectionFailsAtOnceAndSendsNothing() = phoneTest { phone ->
        val machine = phone.machine()
        suspend fun notConnected() {
            val before = phone.server.received.size
            thrown<NotConnectedException> { machine.call("test.echo", params) }
            assertEquals(before, phone.server.received.size)
        }
        notConnected()
        phone.server.answer = { null }
        machine.start()
        phone.attach(phone.attempts.receive())
        phone.settle()
        assertEquals(MachineState.Connecting(person = false), machine.state.value)
        notConnected()
        phone.link.send(phone.server.answerFromExamples(phone.server.requests.single()))
        machine.reaches<MachineState.Connected>()
        phone.links.last().stdout.close()
        machine.reaches<MachineState.Reconnecting>()
        notConnected()
    }

    private fun FakePhone.waitingCall(machine: MachineConnection): Deferred<Result<JsonObject>> =
        scope.async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { machine.call("test.echo", params) }
        }

    @Test
    fun aWaitingCallFailsWithTheReasonTheConnectionEnded() = phoneTest { phone ->
        val ends =
            mapOf<String, (MachineConnection) -> Unit>(
                "The server is stopping" to
                    { _ ->
                        phone.link.send(Bye("stopping", "The server is stopping"))
                    },
                "The server on Workbench ended the connection." to
                    { _ ->
                        phone.links.last().stdout.close()
                    },
                "The connection to Workbench was closed." to { it.close() },
                "Workbench did not answer within 10 seconds." to { it.networkChanged() },
            )
        for ((message, end) in ends) {
            val machine = phone.machine()
            phone.server.answer = phone.server::answerFromExamples
            phone.connected(machine)
            phone.server.answer = { null }
            val call = phone.waitingCall(machine)
            phone.settle()
            assertFalse(call.isCompleted)
            end(machine)
            val failure = call.await().exceptionOrNull()
            assertEquals(message, (failure as ConnectionEndedException).message)
            machine.close()
        }
    }

    @Test
    fun aCancelledCallerDropsTheCallAndItsReplyIsIgnored() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.server.answer = { null }
        val call = phone.waitingCall(machine)
        val request: Request = phone.server.requests.last()
        call.cancelAndJoin()
        phone.link.send(Reply.Success(request.id, params))
        phone.server.answer = { Reply.Success(it.id, JsonObject(emptyMap())) }
        assertEquals(JsonObject(emptyMap()), machine.call("ping", JsonObject(emptyMap())))
    }

    @Test
    fun aCallOverTheLimitFailsAtOnceUntilAnotherIsDone() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.server.answer = { null }
        val calls = List(MAX_CALLS) { phone.waitingCall(machine) }
        suspend fun refused() {
            val failure = thrown<CallException> { machine.call("test.echo", params) }
            assertEquals(CallFailure.TooManyWaiting, failure.failure)
        }
        refused()
        calls[0].cancelAndJoin()
        val replaced = phone.waitingCall(machine)
        refused()
        phone.settle()
        phone.link.send(Reply.Success(phone.server.requests.last().id, params))
        assertEquals(params, replaced.await().getOrThrow())
        phone.server.answer = { Reply.Success(it.id, params) }
        repeat(2) { assertEquals(params, machine.call("test.echo", params)) }
    }

    private fun FakePhone.collect(
        machine: MachineConnection,
        onEvent: suspend (String) -> Unit = {},
    ): MutableList<String> {
        val seen = mutableListOf<String>()
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            machine.events.collect {
                seen.add(it.name)
                onEvent(it.name)
            }
        }
        return seen
    }

    @Test
    fun whatTerminalsPrintArrivesInOrderWithTheEvents() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        val seen = phone.collect(machine)
        phone.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            machine.terminalOutput.collect {
                seen.add((it as TerminalOutput.Bytes).run { "$transfer ${bytes.decodeToString()}" })
            }
        }
        phone.link.send(event("first"))
        phone.link.print(7, "one")
        phone.link.print(7, "two")
        phone.link.send(event("last"))
        phone.settle()
        assertEquals(listOf("first", "7 one", "7 two", "last"), seen)
    }

    @Test
    fun everyEventArrivesInOrderAndAChangeAfterTheDirectorySawIt() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        machine.close()
        val cursors = mutableListOf<Long?>()
        val seen = phone.collect(machine) { cursors.add(machine.directory.cursor?.seq) }
        phone.connected(machine)
        phone.link.send(event("a.later.one"), DirectoryExamples.change(5))
        phone.link.send(
            Event(
                "timeline.changed",
                Json.parseToJsonElement(
                        """{"session":"s","epoch":"e","previous":0,"seq":1,"items":[]}"""
                    )
                    .jsonObject,
            )
        )
        phone.link.send(DirectoryExamples.change(6), event("another"))
        phone.settle()
        val changed = "directory.changed"
        assertEquals(
            listOf("a.later.one", changed, "timeline.changed", changed, "another"),
            seen,
        )
        assertEquals(listOf<Long?>(5, 5, 5, 6, 6), cursors)
    }

    @Test
    fun aCollectorGetsTheEventsFromWhenItStarts() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.link.send(event("before"))
        phone.settle()
        val early = phone.collect(machine)
        phone.link.send(event("first"))
        phone.settle()
        val late = phone.collect(machine)
        phone.link.send(event("second"))
        phone.settle()
        assertEquals(listOf("first", "second") to listOf("second"), early to late)
    }

    @Test
    fun aSlowCollectorStopsTheReadingAndLosesNothing() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        val turns = Channel<Unit>()
        val slow = phone.collect(machine) { turns.receive() }
        val fast = phone.collect(machine)
        phone.link.send(event("1"))
        phone.link.send(event("2"), event("3"))
        val call = phone.waitingCall(machine)
        phone.settle()
        phone.link.send(event("4"))
        phone.settle()
        assertEquals(listOf("1"), slow)
        assertFalse(call.isCompleted)

        turns.send(Unit)
        turns.send(Unit)
        phone.settle()
        assertEquals(listOf("1", "2", "3"), slow)
        assertTrue(call.isCompleted)

        turns.send(Unit)
        phone.settle()
        assertEquals(listOf("1", "2", "3", "4"), slow)
        assertEquals(slow, fast)
    }

    @Test
    fun eventsReadBeforeTheConnectionEndedStillArriveAndBeforeThoseOfTheNext() =
        phoneTest { phone ->
            val machine = phone.machine()
            phone.connected(machine)
            val turns = Channel<Unit>()
            val seen = phone.collect(machine) { turns.receive() }
            phone.link.send(event("1"), event("2"), event("3"), Bye("stopping", "Stopping"))
            machine.reaches<MachineState.Reconnecting>()
            assertEquals(listOf("1"), seen)
            phone.attach(phone.attempts.receive())
            phone.settle()
            phone.link.send(event("4"))
            repeat(3) { turns.send(Unit) }
            machine.reaches<MachineState.Connected>()
            phone.settle()
            assertEquals(listOf("1", "2", "3", "4"), seen)
        }

    private fun Job.running(): Int = children.sumOf { 1 + it.running() }

    @Test
    fun aBlockedCollectorHoldsOneReaderHoweverManyAttemptsFollow() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        val turns = Channel<Unit>()
        val seen = phone.collect(machine) { turns.receive() }
        phone.link.send(event("1"), event("2"), Bye("stopping", "Stopping"))
        machine.reaches<MachineState.Reconnecting>()
        val duringAndAfter =
            List(5) {
                phone.attach(phone.attempts.receive())
                phone.settle()
                val during = phone.job.running()
                machine.reaches<MachineState.Failed>()
                phone.settle()
                during to phone.job.running()
            }
        assertEquals(List(5) { duringAndAfter.first() }, duringAndAfter)
        val machineReaderAndCollector = 3
        assertEquals(machineReaderAndCollector, phone.job.children.count())

        phone.attach(phone.attempts.receive())
        phone.settle()
        phone.link.send(event("3"))
        repeat(2) { turns.send(Unit) }
        machine.reaches<MachineState.Connected>()
        phone.settle()
        assertEquals(listOf("1", "2", "3"), seen)
    }

    @Test
    fun aNewConnectionIsDistinctEvenWithTheSameHello() = phoneTest { phone ->
        val machine = phone.machine()
        val first = phone.connected(machine)
        machine.close()
        machine.reaches<MachineState.Idle>()
        val second = phone.connected(machine)
        assertEquals(first.app, second.app)
        assertFalse(first == second)
    }

    @Test
    fun onlyAServerThatTakesNamesIsToldTheNameAndKeyOfThisPhone() = phoneTest { phone ->
        val key = phone.keys.getOrMake().publicKey
        for (takes in listOf(false, true)) {
            phone.server.received.clear()
            phone.server.greeting =
                Hello(
                    1,
                    if (takes) listOf(Phones.NAMES) else listOf(Phones.FEATURE),
                    AppInfo("whaleshark-server", "3.2.1"),
                )
            val machine = phone.machine()
            phone.connected(machine)
            phone.settle()
            assertEquals(
                if (takes) listOf(Phones.introduce("Pixel 11", key).params) else emptyList(),
                phone.server.requests
                    .filter { it.method == Phones.introduce.name }
                    .map { it.params },
            )
            assertTrue(machine.state.value is MachineState.Connected)
            machine.close()
        }
    }

    @Test
    fun aPhoneWithoutAKeyTellsItsNameAndMakesNoKey() = phoneTest { phone ->
        phone.server.greeting =
            Hello(1, listOf(Phones.NAMES), AppInfo("whaleshark-server", "3.2.1"))
        phone.connected(phone.machine())
        phone.settle()
        assertEquals(
            listOf(Phones.introduce("Pixel 11").params),
            phone.server.requests.filter { it.method == Phones.introduce.name }.map { it.params },
        )
        assertEquals(PhoneKeyState.None, phone.keys.read())
    }
}
