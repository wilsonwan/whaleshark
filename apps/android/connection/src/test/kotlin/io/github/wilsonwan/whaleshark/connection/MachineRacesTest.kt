package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.HOME
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.MAX_WAITING_CALLS
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MachineRacesTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var fixture: AttachFixture
    private val noParams = JsonObject(emptyMap())
    private val appInfo = (ScriptedServer().greeting as Hello).app

    @Before
    fun makeFixture() {
        fixture = AttachFixture(temporary)
    }

    @After
    fun stop() {
        fixture.close()
        fixture.prompts.askedNothing()
    }

    private fun phoneTest(body: suspend TestScope.(FakePhone) -> Unit) = runTest {
        val phone = FakePhone(this, fixture)
        body(phone)
        phone.end()
    }

    private val ends: Map<String, suspend (FakePhone, MachineConnection) -> Unit> =
        mapOf(
            "idle" to { _, _ -> },
            "connecting" to
                { phone, machine ->
                    machine.start()
                    phone.attempts.receive()
                },
            "connecting for the person" to
                { phone, machine ->
                    machine.connect()
                    phone.attempts.receive()
                },
            "waiting for the directory" to
                { phone, machine ->
                    phone.server.answer = { null }
                    machine.connect()
                    phone.attach(phone.attempts.receive())
                    phone.settle()
                },
            "connected" to { phone, machine -> phone.connected(machine) },
            "reconnecting" to
                { phone, machine ->
                    phone.connected(machine)
                    phone.links.last().stdout.close()
                    machine.reaches<MachineState.Reconnecting>()
                },
            "failed" to failing(AttachResult.Failed("No luck.")),
            "not running" to failing(AttachResult.NotRunning),
            "not installed" to failing(AttachResult.NotInstalled(NotInstalledReason.Old)),
            "needs the person" to failing(AttachResult.NeedsPerson(NeedsPersonReason.AuthRejected)),
            "incompatible" to
                { phone, machine ->
                    phone.server.greeting = Hello(2, emptyList(), appInfo)
                    machine.start()
                    phone.attach(phone.attempts.receive())
                    machine.reaches<MachineState.Incompatible>()
                },
        )

    private fun failing(
        failure: AttachResult.Failure
    ): suspend (FakePhone, MachineConnection) -> Unit = { phone, machine ->
        machine.start()
        phone.attempts.receive().end(failure)
        phone.settle()
    }

    @Test
    fun closingLeavesNothingOpenAndOnlyAStateForThePersonStays() {
        for ((name, reach) in ends) phoneTest { phone ->
            val machine = phone.machine()
            reach(phone, machine)
            val reached = machine.state.value
            val stays = name in listOf("needs the person", "incompatible")
            machine.close()
            machine.networkChanged()
            machine.foreground()
            phone.settle()
            assertEquals(name, if (stays) reached else MachineState.Idle, machine.state.value)
            phone.nothingIsOpen()
            delay(1.days)
            phone.noAttempt()
            machine.start()
            phone.settle()
            assertEquals(name, !stays, phone.attempts.tryReceive().isSuccess)
            if (stays) {
                assertEquals(name, reached, machine.state.value)
                machine.connect()
                assertTrue(name, phone.attemptNow().person)
            }
        }
    }

    @Test
    fun cancellingTheScopeInAnyStateEndsInIdleForGood() {
        for ((name, reach) in ends) phoneTest { phone ->
            val machine = phone.machine()
            reach(phone, machine)
            phone.end()
            assertEquals(name, MachineState.Idle, machine.state.value)
            machine.connect()
            phone.settle()
            phone.noAttempt()
            thrown<NotConnectedException> { machine.call("ping", noParams) }
        }
    }

    @Test
    fun closingKeepsTheDirectoryAndTheNextConnectionResumesFromIt() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        machine.close()
        machine.reaches<MachineState.Idle>()
        assertEquals(3, machine.directory.snapshot.value.entities.size)
        phone.connected(machine)
        assertEquals(4L, machine.directory.cursor?.seq)
        assertEquals(
            listOf(noParams, DirectoryExamples.cursorParams(seq = 3)),
            phone.server.requests.map { it.params },
        )
    }

    @Test
    fun aConnectionThatEndsAsItIsClosedIsNotTriedAgain() = phoneTest { phone ->
        for (closeFirst in listOf(true, false)) {
            val machine = phone.machine()
            phone.connected(machine)
            if (closeFirst) machine.close()
            phone.links.last().stdout.close()
            if (!closeFirst) machine.close()
            phone.settle()
            assertEquals(MachineState.Idle, machine.state.value)
            delay(1.days)
            phone.noAttempt()
        }
    }

    @Test
    fun anAttemptThatSucceedsAsItIsStoppedLeavesNothingOpen() = phoneTest { phone ->
        for (person in listOf(false, true)) {
            val machine = phone.machine()
            machine.start()
            val attempt = phone.attempts.receive()
            phone.attach(attempt)
            if (person) machine.connect() else machine.close()
            phone.settle()
            phone.nothingIsOpenBut(if (person) 1 else 0)
            assertEquals(
                if (person) MachineState.Connecting(person = true) else MachineState.Idle,
                machine.state.value,
            )
            machine.close()
            phone.attempts.tryReceive()
            phone.settle()
        }
    }

    private fun FakePhone.nothingIsOpenBut(attempts: Int) {
        assertTrue(links.all { it.closed == 1 })
        assertEquals(attempts, running)
    }

    @Test
    fun aNetworkChangeAndThePersonAtOnceMakeOneAttemptForThePerson() = phoneTest { phone ->
        for (networkFirst in listOf(true, false)) {
            val machine = phone.machine()
            machine.start()
            phone.attempts.receive().end(AttachResult.NotRunning)
            phone.settle()
            if (networkFirst) machine.networkChanged()
            machine.connect()
            if (!networkFirst) machine.networkChanged()
            phone.settle()
            assertEquals(1, phone.running)
            assertEquals(MachineState.Connecting(person = true), machine.state.value)
            machine.close()
            phone.settle()
            while (phone.attempts.tryReceive().isSuccess) continue
        }
    }

    private fun FakePhone.pings() = server.requests.count { it.method == "ping" }

    @Test
    fun aPingIsSentWhenTheAppComesBackAndWhenTheNetworkChanges() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        assertEquals(0, phone.pings())
        machine.foreground()
        phone.settle()
        assertEquals(1, phone.pings())
        machine.networkChanged()
        phone.settle()
        assertEquals(2, phone.pings())
        delay(1.minutes)
        assertTrue(machine.state.value is MachineState.Connected)
        phone.noAttempt()
    }

    @Test
    fun aPingWithoutAReplyFor10SecondsStartsAnAttemptAtOnce() = phoneTest { phone ->
        for (ask in listOf(MachineConnection::foreground, MachineConnection::networkChanged)) {
            val machine = phone.machine()
            phone.server.answer = phone.server::answerFromExamples
            phone.connected(machine)
            phone.server.answer = { null }
            ask(machine)
            phone.settle()
            val attempt = phone.attemptAfter(10.seconds)
            assertEquals(HOME to false, attempt.address to attempt.person)
            assertEquals(MachineState.Connecting(person = false), machine.state.value)
            phone.nothingIsOpenBut(1)
            machine.close()
            phone.settle()
        }
    }

    @Test
    fun aReplyWithinTheLimitKeepsTheConnectionEvenWhenItIsAnError() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.server.answer = { null }
        machine.foreground()
        phone.settle()
        delay(10.seconds - 1.milliseconds)
        val ping = phone.server.requests.last()
        phone.link.send(Reply.Failure(ping.id, ReplyError(ErrorCodes.INTERNAL, "No")))
        delay(1.days)
        assertTrue(machine.state.value is MachineState.Connected)
        phone.noAttempt()
    }

    @Test
    fun aNetworkChangeDuringAPingIsCheckedAfterIt() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.server.answer = { null }
        machine.foreground()
        phone.settle()
        repeat(3) { machine.networkChanged() }
        phone.settle()
        assertEquals(1, phone.pings())
        phone.link.send(phone.server.answerFromExamples(phone.server.requests.last()))
        phone.settle()
        assertEquals(2, phone.pings())
        phone.attemptAfter(10.seconds)
    }

    @Test
    fun aConnectionMadeDuringANetworkChangeIsChecked() = phoneTest { phone ->
        val machine = phone.machine()
        machine.connect()
        val attempt = phone.attempts.receive()
        machine.networkChanged()
        phone.settle()
        phone.attach(attempt)
        machine.reaches<MachineState.Connected>()
        phone.settle()
        assertEquals(1, phone.pings())
        phone.links.last().stdout.close()
        machine.reaches<MachineState.Reconnecting>()
        phone.attemptAfter(1.seconds)
    }

    private fun FakePhone.unanswered(count: Int, call: suspend () -> Unit) =
        repeat(count) {
            scope.launch {
                try {
                    call()
                } catch (_: Exception) {
                    return@launch
                }
            }
        }

    private fun FakePhone.unansweredCalls(machine: MachineConnection) =
        unanswered(MAX_WAITING_CALLS) { machine.call("folders.list", noParams) }

    @Test
    fun aPingGoesOutHoweverManyCallsWait() = phoneTest { phone ->
        for (pingIsAnswered in listOf(true, false)) {
            val machine = phone.machine()
            phone.server.answer = phone.server::answerFromExamples
            phone.connected(machine)
            phone.server.answer = {
                if (pingIsAnswered && it.method == "ping") phone.server.answerFromExamples(it)
                else null
            }
            phone.unansweredCalls(machine)
            phone.unanswered(1) { machine.directory.subscribe() }
            phone.settle()
            val before = phone.pings()
            machine.networkChanged()
            phone.settle()
            assertEquals(before + 1, phone.pings())
            if (pingIsAnswered) {
                delay(1.days)
                assertTrue(machine.state.value is MachineState.Connected)
                phone.noAttempt()
            } else {
                phone.attemptAfter(10.seconds)
            }
            machine.close()
            phone.settle()
        }
    }

    @Test
    fun aPingThisAppCannotSendIsNoAnswer() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        phone.server.answer = { null }
        phone.unansweredCalls(machine)
        phone.unanswered(2) { machine.directory.subscribe() }
        phone.settle()
        machine.networkChanged()
        phone.settle()
        assertEquals(0, phone.pings())
        phone.attemptAfter(10.seconds)
    }
}
