package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.HOME
import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.TAILNET
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.AuthRejected
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyChanged
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyUnknown
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.KeyUnreadable
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.SignInNeeded
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIBRARY
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MISSION_RESTART
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MachineStateTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var fixture: AttachFixture
    private val changedHome = HostKeyChanged(HOME, "SHA256:old", "SHA256:new")
    private val changedTailnet = HostKeyChanged(TAILNET, "SHA256:old2", "SHA256:new2")
    private val notFound = AttachResult.Unreachable(HOME, UnreachableKind.Dns)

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

    private suspend fun FakePhone.next() = attempts.receive()

    @Test
    fun admissionRetriesSignInQuietlyButNeverAChangedKey() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        val reasons =
            listOf(HostKeyUnknown(HOME), NeedsPersonReason.KeyNotKnown, SignInNeeded, AuthRejected)
        for (reason in reasons) {
            phone.next().end(AttachResult.NeedsPerson(reason))
            phone.settle()
            machine.admitted()
            phone.settle()
            assertEquals(MachineState.Connecting(false), machine.state.value)
        }
        phone.next().end(AttachResult.NeedsPerson(changedHome))
        phone.settle()
        machine.admitted()
        phone.settle()
        phone.noAttempt()
        assertEquals(MachineState.NeedsPerson(changedHome), machine.state.value)
    }

    @Test
    fun nothingIsTriedUntilTheAppAsks() = phoneTest { phone ->
        val machine = phone.machine()
        machine.networkChanged()
        machine.foreground()
        machine.close()
        delay(1.days)
        phone.noAttempt()
        assertEquals(MachineState.Idle, machine.state.value)
    }

    @Test
    fun bothKindsOfAttemptConnect() = phoneTest { phone ->
        for (person in listOf(false, true)) {
            val machine = phone.machine()
            if (person) machine.connect() else machine.start()
            val attempt = phone.next()
            assertEquals(person, attempt.person)
            assertEquals(MachineState.Connecting(person), machine.state.value)
            phone.attach(attempt)
            assertEquals(
                MachineState.Connected(
                    AppInfo("whaleshark-server", "3.2.1"),
                    emptyList(),
                    emptyList(),
                ),
                machine.reaches<MachineState.Connected>(),
            )
            assertEquals(3L, machine.directory.cursor?.seq)
            machine.start()
            machine.connect()
            delay(1.days)
            phone.noAttempt()
            assertTrue(machine.state.value is MachineState.Connected)
        }
    }

    @Test
    fun theColoursAndFilesOfProjectsNeedOnlyTheServer() = phoneTest { phone ->
        phone.server.greeting =
            (phone.server.greeting as Hello).copy(features = listOf(MISSION_LOOKS, MISSION_LIBRARY))
        val machine = phone.machine()
        machine.start()
        phone.attach(phone.next())
        val state = machine.reaches<MachineState.Connected>()
        assertTrue(state.missionLooks)
        assertTrue(state.missionLibrary)
        assertEquals(emptyList<String>(), state.features)
    }

    @Test
    fun onlyTheServerAnnouncesCoordinatorRestart() = phoneTest { phone ->
        phone.server.greeting =
            (phone.server.greeting as Hello).copy(features = listOf(MISSION_RESTART))
        val machine = phone.machine()
        machine.start()
        phone.attach(phone.next())
        val state = machine.reaches<MachineState.Connected>()
        assertTrue(state.missionRestart)
        assertEquals(emptyList<String>(), state.features)
    }

    @Test
    fun connectedComesOnlyAfterTheDirectoryAnswered() = phoneTest { phone ->
        phone.server.answer = { null }
        val machine = phone.machine()
        machine.start()
        phone.attach(phone.next())
        phone.settle()
        assertEquals(listOf("directory.subscribe"), phone.server.requests.map { it.method })
        assertEquals(MachineState.Connecting(person = false), machine.state.value)
        val request = phone.server.requests.single()
        phone.links.single().server.send(phone.server.answerFromExamples(request))
        machine.reaches<MachineState.Connected>()
    }

    @Test
    fun aReasonForThePersonStopsTheRetriesUntilTheyTryAgain() = phoneTest { phone ->
        val reasons =
            listOf(HostKeyUnknown(HOME), changedHome, SignInNeeded, AuthRejected, KeyUnreadable)
        val machine = phone.machine()
        machine.start()
        for (reason in reasons) {
            phone.next().end(AttachResult.NeedsPerson(reason))
            phone.settle()
            assertEquals(MachineState.NeedsPerson(reason), machine.state.value)
            machine.start()
            machine.networkChanged()
            machine.foreground()
            delay(1.days)
            phone.noAttempt()
            machine.connect()
        }
        assertTrue(phone.next().person)
    }

    @Test
    fun aServerThatIsNotInstalledIsLookedForEveryFiveMinutes() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        var attempt = phone.next()
        for (reason in NotInstalledReason.entries + NotInstalledReason.entries) {
            attempt.end(AttachResult.NotInstalled(reason))
            phone.settle()
            assertEquals(MachineState.NotInstalled(reason, NOW + 300_000), machine.state.value)
            machine.networkChanged()
            attempt = phone.attemptAfter(5.minutes)
            assertEquals(false, attempt.person)
        }
        attempt.end(AttachResult.NotInstalled(NotInstalledReason.Missing))
        machine.reaches<MachineState.NotInstalled>()
        machine.connect()
        phone.settle()
        assertTrue(phone.next().person)
    }

    @Test
    fun aServerWithAnotherMajorVersionIsNotTriedAgainUntilThePersonDoes() = phoneTest { phone ->
        phone.server.greeting = Hello(2, emptyList(), AppInfo("whaleshark-server", "9.0.0"))
        val machine = phone.machine()
        machine.start()
        phone.attach(phone.next())
        assertEquals(
            MachineState.Incompatible(AppInfo("whaleshark-server", "9.0.0"), 2),
            machine.reaches<MachineState.Incompatible>(),
        )
        assertEquals(emptyList<Any>(), phone.server.requests)
        phone.nothingIsOpen()
        machine.networkChanged()
        machine.foreground()
        delay(1.days)
        phone.noAttempt()
        machine.connect()
        assertTrue(phone.next().person)
    }

    @Test
    fun aConnectionThatEndsAfterTheNetworkChangedIsTriedAgainAtOnce() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        phone.attach(phone.next())
        machine.reaches<MachineState.Connected>()
        machine.networkChanged()
        phone.settle()
        phone.links.single().server.send(Bye("stopping", "Stopping"))
        phone.settle()
        phone.attemptNow()
    }

    private val waits = listOf(1, 2, 4, 8, 16, 30, 30)

    @Test
    fun eachKindOfRetryWaitsLongerUpTo30Seconds() = phoneTest { phone ->
        val failures =
            listOf(
                AttachResult.Failed("No luck.") to
                    { at: Long ->
                        MachineState.Failed("No luck.", at)
                    },
                AttachResult.NotRunning to { at: Long -> MachineState.NotRunning(at) },
                notFound to
                    { at: Long ->
                        MachineState.Failed("10.0.0.7 could not be found.", at)
                    },
            )
        for ((failure, state) in failures) {
            val machine = phone.machine()
            machine.start()
            var attempt = phone.next()
            for (wait in waits) {
                attempt.end(failure)
                phone.settle()
                assertEquals(state(NOW + wait * 1000), machine.state.value)
                attempt = phone.attemptAfter(wait.seconds)
                assertEquals(false, attempt.person)
            }
            machine.close()
        }
    }

    private val silent = AttachResult.Unreachable(HOME, UnreachableKind.TimeOut)
    private val off = MachineState.Offline(silent.message)

    @Test
    fun aComputerThatIsOffIsNotTriedAgainByItself() = phoneTest { phone ->
        val machine = phone.machine(HOME)
        machine.start()
        phone.next().end(silent)
        phone.settle()
        assertTrue(machine.state.value is MachineState.Failed)
        phone.next().end(silent)
        phone.settle()
        assertEquals(off, machine.state.value)
        delay(1.days)
        phone.noAttempt()
        for (change in listOf(machine::foreground, machine::networkChanged)) {
            change()
            phone.settle()
            phone.attemptNow().end(silent)
            phone.settle()
            assertEquals(off, machine.state.value)
            delay(1.days)
            phone.noAttempt()
        }
        machine.connect()
        phone.attach(phone.next())
        machine.reaches<MachineState.Connected>()
    }

    @Test
    fun aComputerThatRefusesIsOn() = phoneTest { phone ->
        val machine = phone.machine(HOME)
        machine.start()
        for (kind in listOf(UnreachableKind.TimeOut, UnreachableKind.Refused)) {
            repeat(3) {
                phone.next().end(AttachResult.Unreachable(HOME, UnreachableKind.Refused))
                phone.next().end(AttachResult.Unreachable(HOME, kind))
            }
            phone.settle()
            assertTrue(machine.state.value is MachineState.Failed)
        }
    }

    @Test
    fun aPairingThatEndedWaitsForThePersonAndCanConnectAgain() = phoneTest { phone ->
        val machine = phone.machine(HOME, TAILNET)
        machine.start()
        phone.attach(phone.next())
        machine.reaches<MachineState.Connected>()
        phone.link.send(Bye("pairing_ended", "Access ended."))
        machine.reaches<MachineState.NeedsPerson>()
        assertEquals(
            MachineState.NeedsPerson(NeedsPersonReason.KeyNotKnown, pairingEnded = true),
            machine.state.value,
        )
        machine.networkChanged()
        machine.foreground()
        delay(1.days)
        phone.noAttempt()
        machine.connect()
        phone.attach(phone.next())
        machine.reaches<MachineState.Connected>()
    }

    @Test
    fun aComputerWhoseConnectionWasLostHasTimeToRestart() = phoneTest { phone ->
        val machine = phone.machine(HOME)
        machine.start()
        phone.attach(phone.next())
        machine.reaches<MachineState.Connected>()
        phone.link.send(Bye("stopping", "The server is stopping"))
        machine.reaches<MachineState.Reconnecting>()
        repeat(5) {
            phone.next().end(silent)
            phone.settle()
            assertTrue(machine.state.value is MachineState.Failed)
        }
        phone.now += RESTART_LIMIT.inWholeMilliseconds
        phone.next().end(silent)
        phone.settle()
        assertEquals(off, machine.state.value)
    }

    @Test
    fun aWaitIsShortenedByAtMostAFifth() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        for ((shortening, wait) in listOf(1.0 to 800L, 0.5 to 1800L, 1.0 to 3200L)) {
            phone.shortening = shortening
            phone.next().end(AttachResult.NotRunning)
            phone.settle()
            assertEquals(MachineState.NotRunning(NOW + wait), machine.state.value)
            delay(wait.milliseconds)
        }
        phone.next()
    }

    @Test
    fun aConnectionStartsTheWaitsAgainOnlyAfter60Seconds() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        for (wait in listOf(1, 2, 4)) {
            phone.next().end(AttachResult.NotRunning)
            phone.settle()
            delay(wait.seconds)
        }
        suspend fun lostAfter(seconds: Int): MachineState.Reconnecting {
            phone.attach(phone.next())
            machine.reaches<MachineState.Connected>()
            delay(seconds.seconds)
            phone.link.send(Bye("stopping", "The server is stopping"))
            return machine.reaches()
        }
        assertEquals(
            MachineState.Reconnecting(NOW + 8_000, "The server is stopping"),
            lostAfter(59),
        )
        assertEquals(1_000, lostAfter(60).nextAttemptAt - NOW)
        assertEquals(2_000, lostAfter(0).nextAttemptAt - NOW)
    }

    @Test
    fun thePersonAndAFreshStartBeginWithTheShortestWait() = phoneTest { phone ->
        val machine = phone.machine()
        suspend fun failTwice() {
            repeat(2) {
                phone.next().end(AttachResult.NotRunning)
                phone.settle()
            }
        }
        machine.start()
        failTwice()
        assertEquals(MachineState.NotRunning(NOW + 2_000), machine.state.value)
        machine.connect()
        phone.next().end(AttachResult.NotRunning)
        phone.settle()
        assertEquals(MachineState.NotRunning(NOW + 1_000), machine.state.value)
        failTwice()
        machine.close()
        machine.start()
        phone.next().end(AttachResult.NotRunning)
        phone.settle()
        assertEquals(MachineState.NotRunning(NOW + 1_000), machine.state.value)
    }

    @Test
    fun aNetworkChangeEndsAWaitAndTheAttemptItMeetsAndShortensTheNextWaits() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        repeat(6) {
            phone.attemptNow().end(notFound)
            phone.settle()
            phone.noAttempt()
            machine.networkChanged()
        }
        phone.attemptNow()
        machine.networkChanged()
        phone.settle()
        assertEquals(1, phone.running)
        phone.attemptNow().end(notFound)
        phone.settle()
        assertEquals(NOW + 1_000, (machine.state.value as MachineState.Failed).nextAttemptAt)
        phone.attemptAfter(1.seconds)
    }

    @Test
    fun aNetworkChangeLeavesTheAttemptOfThePersonAloneAndFollowsItAtOnce() = phoneTest { phone ->
        val machine = phone.machine()
        machine.connect()
        val attempt = phone.next()
        machine.networkChanged()
        delay(5.seconds)
        phone.noAttempt()
        attempt.end(notFound)
        assertEquals(false, phone.attemptNow().person)
    }

    @Test
    fun comingToTheForegroundReplacesOnlyAnAttemptThatTakesLong() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        phone.next()
        machine.foreground()
        delay(1.seconds)
        phone.noAttempt()
        delay(2.seconds)
        machine.foreground()
        phone.attemptNow()
        assertEquals(1, phone.running)
    }

    @Test
    fun comingToTheForegroundEndsALongWaitWithAPauseBetweenAttempts() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        var attempt = phone.next()
        for (wait in waits.take(5)) {
            attempt.end(notFound)
            attempt = phone.attemptAfter(wait.seconds)
        }
        attempt.end(notFound)
        phone.settle()
        repeat(5) { machine.foreground() }
        attempt = phone.attemptAfter(2.seconds)
        for (wait in waits.take(4)) {
            attempt.end(notFound)
            attempt = phone.attemptAfter(wait.seconds)
        }
        attempt.end(notFound)
        delay(10.seconds)
        phone.noAttempt()
        machine.foreground()
        phone.attemptNow().end(notFound)
        phone.settle()
        phone.attemptAfter(1.seconds)
    }

    @Test
    fun thePersonReplacesABackgroundAttemptOnceItHasEnded() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        val background = phone.next()
        machine.connect()
        machine.connect()
        val person = phone.next()
        assertEquals(listOf(false, true), listOf(background.person, person.person))
        assertEquals(1, phone.running)
        assertEquals(MachineState.Connecting(person = true), machine.state.value)
        machine.connect()
        machine.start()
        machine.foreground()
        phone.settle()
        phone.noAttempt()
        assertEquals(1, phone.running)
        phone.attach(person)
        machine.reaches<MachineState.Connected>()
        delay(1.minutes)
        phone.noAttempt()
    }

    private suspend fun FakePhone.next(count: Int) = List(count) { next() }

    @Test
    fun anUnreachableAddressIsFollowedByTheOthersAndTheLastThatWorkedComesFirst() =
        phoneTest { phone ->
            val third = Address("bench.lan", 2222)
            val machine = phone.machine(HOME, TAILNET, third)
            machine.start()
            val first = phone.attemptNow()
            assertEquals(HOME, first.address)
            phone.noAttempt()
            first.end(AttachResult.Unreachable(HOME, UnreachableKind.Dns))
            val others = phone.next(2)
            assertEquals(listOf(TAILNET, third), others.map { it.address })
            others[0].end(AttachResult.Unreachable(TAILNET, UnreachableKind.Refused))
            phone.attach(others[1])
            machine.reaches<MachineState.Connected>()
            phone.link.send(Bye("stopping", "The server is stopping"))

            val again = phone.next()
            assertEquals(third, again.address)
            phone.settle()
            phone.noAttempt()
            again.end(AttachResult.Unreachable(third, UnreachableKind.TimeOut))
            val last = phone.next(2)
            assertEquals(listOf(HOME, TAILNET), last.map { it.address })
            last[1].end(AttachResult.Unreachable(TAILNET, UnreachableKind.Refused))
            last[0].end(AttachResult.Unreachable(HOME, UnreachableKind.Unreachable))
            val failed = machine.reaches<MachineState.Failed>()
            assertEquals("100.101.102.103:22 refused the connection.", failed.message)
        }

    @Test
    fun aComputerThatAnswersEndsTheAttempt() = phoneTest { phone ->
        val answers =
            listOf(
                AttachResult.NotInstalled(NotInstalledReason.Old),
                AttachResult.NotRunning,
            )
        for (answer in answers) {
            val machine = phone.machine(HOME, TAILNET)
            machine.start()
            phone.next().end(answer)
            phone.settle()
            phone.noAttempt()
            assertTrue("$answer", machine.state.value !is MachineState.Connecting)
            machine.close()
        }
    }

    @Test
    fun aFailureAtOneAddressIsShownOnlyWhenNoOtherLeadsThere() = phoneTest { phone ->
        val failures =
            listOf(
                AttachResult.NeedsPerson(AuthRejected),
                AttachResult.NeedsPerson(SignInNeeded),
                AttachResult.NeedsPerson(KeyUnreadable),
                AttachResult.NeedsPerson(HostKeyUnknown(HOME)),
                AttachResult.Failed("No luck."),
            )
        for (failure in failures) {
            val machine = phone.machine(HOME, TAILNET)
            machine.start()
            phone.next().end(failure)
            phone.attach(phone.next())
            machine.reaches<MachineState.Connected>()
            machine.close()
            machine.reaches<MachineState.Idle>()

            val refused = phone.machine(HOME, TAILNET)
            refused.start()
            phone.next().end(failure)
            phone.next().end(AttachResult.Unreachable(TAILNET, UnreachableKind.TimeOut))
            phone.settle()
            when (failure) {
                is AttachResult.NeedsPerson ->
                    assertEquals(MachineState.NeedsPerson(failure.reason), refused.state.value)
                else -> assertEquals("No luck.", refused.reaches<MachineState.Failed>().message)
            }
            refused.close()
        }
    }

    @Test
    fun thePersonIsAskedOnceNoAddressLeadsThereWithoutThem() = phoneTest { phone ->
        val machine = phone.machine(HOME, TAILNET)
        machine.connect()
        val home = phone.next()
        home.end(AttachResult.NeedsPerson(SignInNeeded))
        val slow = phone.next()
        assertEquals(listOf(false, false), listOf(home.person, slow.person))
        val asked = phone.attemptAfter(BEFORE_QUESTION)
        assertEquals(HOME to true, asked.address to asked.person)
        assertEquals(1, phone.running)
        phone.attach(asked)
        machine.reaches<MachineState.Connected>()
    }

    @Test
    fun anAddressWithAChangedHostKeyIsReportedWhenAnotherConnects() = phoneTest { phone ->
        for (person in listOf(false, true)) {
            val machine = phone.machine(HOME, TAILNET)
            if (person) machine.connect() else machine.start()
            phone.next().end(AttachResult.NeedsPerson(changedHome))
            val second = phone.next()
            assertEquals(TAILNET, second.address)
            phone.attach(second)
            assertEquals(
                listOf(changedHome),
                machine.reaches<MachineState.Connected>().changedHostKeys,
            )

            phone.link.send(Bye("stopping", "The server is stopping"))
            val third = phone.next()
            assertEquals(TAILNET, third.address)
            phone.attach(third)
            assertEquals(
                emptyList<HostKeyChanged>(),
                machine.reaches<MachineState.Connected>().changedHostKeys,
            )
        }
    }

    @Test
    fun aChangedHostKeyStopsTheRetriesWhenNoAddressConnects() = phoneTest { phone ->
        val unreachable = AttachResult.Unreachable(TAILNET, UnreachableKind.TimeOut)
        val endings =
            listOf(unreachable, AttachResult.NeedsPerson(changedTailnet), AttachResult.NotRunning)
        for (person in listOf(false, true)) {
            for (second in endings) {
                val machine = phone.machine(HOME, TAILNET)
                if (person) machine.connect() else machine.start()
                phone.next().end(AttachResult.NeedsPerson(changedHome))
                phone.next().end(second)
                phone.settle()
                assertEquals(MachineState.NeedsPerson(changedHome), machine.state.value)
                delay(1.days)
                phone.noAttempt()
            }
            val machine = phone.machine(HOME, TAILNET)
            if (person) machine.connect() else machine.start()
            phone.next().end(AttachResult.NeedsPerson(changedHome))
            phone.server.greeting = Bye("busy", "The server already has 256 connections")
            phone.attach(phone.next())
            phone.settle()
            assertEquals(MachineState.NeedsPerson(changedHome), machine.state.value)
        }
    }

    @Test
    fun theMessageSaysWhenTailscaleLooksOff() = phoneTest { phone ->
        suspend fun message(address: Address, kind: UnreachableKind, vpn: Boolean): String {
            phone.vpnIsActive = vpn
            val machine = phone.machine(address)
            machine.start()
            phone.next().end(AttachResult.Unreachable(address, kind))
            return machine.reaches<MachineState.Failed>().message.also { machine.close() }
        }
        assertEquals(
            "100.101.102.103:22 did not answer in time. Tailscale looks off on this phone.",
            message(TAILNET, UnreachableKind.TimeOut, vpn = false),
        )
        assertEquals(
            "100.101.102.103:22 did not answer in time.",
            message(TAILNET, UnreachableKind.TimeOut, vpn = true),
        )
        assertEquals(
            "10.0.0.7:22 did not answer in time.",
            message(HOME, UnreachableKind.TimeOut, vpn = false),
        )
    }

    private suspend fun FakePhone.failsWith(message: String) {
        val machine = machine()
        machine.start()
        attach(next())
        assertEquals(
            MachineState.Failed(message, NOW + 1_000),
            machine.reaches<MachineState.Failed>(),
        )
        assertEquals(1, links.last().closed)
        attemptAfter(1.seconds)
        machine.close()
    }

    @Test
    fun aByeBeforeTheHelloFailsWithItsMessageAndIsRetried() = phoneTest { phone ->
        phone.server.greeting = Bye("busy", "The server already has 256 connections")
        phone.failsWith("The server already has 256 connections")
        phone.server.greeting = Bye("busy", "m".repeat(400))
        phone.failsWith("m".repeat(300))
        phone.server.greeting = Bye("busy", "Too\u0007 busy")
        phone.failsWith("Too? busy")
        phone.server.greeting = Bye("busy", "")
        phone.failsWith("The server on Workbench ended the connection.")
    }

    @Test
    fun aServerThatDoesNotFollowTheProtocolFailsAndIsRetried() = phoneTest { phone ->
        phone.server.greeting = event("too.early")
        phone.failsWith(
            "This app could not read the server on Workbench: " +
                "a event message came before the server's hello."
        )
        phone.server.greeting = ScriptedServer().greeting
        phone.server.answer = {
            Reply.Failure(it.id, ReplyError(ErrorCodes.INTERNAL, "secret-detail"))
        }
        phone.failsWith("The server on Workbench did not send its directory.")
    }

    @Test
    fun theStartOfTheProtocolGetsTheTimeTheStatusLineLeft() = phoneTest { phone ->
        phone.server.answer = { null }
        val machine = phone.machine()
        machine.start()
        phone.attach(phone.next(), timeLeft = 12.seconds)
        delay(12.seconds - 1.milliseconds)
        phone.settle()
        assertEquals(MachineState.Connecting(person = false), machine.state.value)
        delay(1.milliseconds)
        phone.settle()
        assertEquals(
            MachineState.Failed("Workbench did not answer within 30 seconds.", NOW + 1_000),
            machine.state.value,
        )
        phone.nothingIsOpen()
    }

    @Test
    fun onlyTheChangedAttemptRetriesAndNeverWhileHiddenOrAsAPerson() = phoneTest { phone ->
        phone.verifiedKey = hostKeyOf(ed25519Pair())
        val machine = phone.machine()
        machine.start()
        phone.next().end(AttachResult.NotInstalled(NotInstalledReason.Missing))
        phone.settle()
        val missing = checkNotNull(machine.currentAttach)
        machine.visible(false)
        machine.retryAfterChange(missing)
        phone.settle()
        phone.noAttempt()
        machine.visible(true)
        machine.foreground()
        phone.server.greeting = Hello(0, emptyList(), AppInfo("server", "1.0.0"))
        phone.attach(phone.attemptNow().also { assertTrue(!it.person) })
        phone.settle()
        val old = checkNotNull(machine.currentAttach)
        assertTrue(old.state is MachineState.Incompatible)
        machine.retryAfterChange(missing)
        phone.settle()
        phone.noAttempt()
        machine.retryAfterChange(old)
        phone.attach(phone.attemptNow().also { assertTrue(!it.person) })
        phone.settle()
        assertEquals(old.state, machine.state.value)
        machine.retryAfterChange(old)
        phone.settle()
        phone.noAttempt()
        val newer = checkNotNull(machine.currentAttach)
        machine.connect()
        machine.retryAfterChange(newer)
        val person = phone.attemptNow()
        assertTrue(person.person)
        person.end(AttachResult.NeedsPerson(SignInNeeded))
        phone.settle()
        machine.retryAfterChange(newer)
        phone.settle()
        phone.noAttempt()
        assertEquals(MachineState.NeedsPerson(SignInNeeded), machine.state.value)
    }

    @Test
    fun returningDoesNotRetryAReplacementAttempt() = phoneTest { phone ->
        phone.verifiedKey = hostKeyOf(ed25519Pair())
        val machine = phone.machine()
        machine.start()
        phone.next().end(AttachResult.NotInstalled(NotInstalledReason.Missing))
        phone.settle()
        machine.visible(false)
        machine.retryAfterChange(checkNotNull(machine.currentAttach))
        machine.connect()
        phone.attemptNow().end(AttachResult.NotInstalled(NotInstalledReason.Missing))
        phone.settle()
        machine.visible(true)
        machine.foreground()
        phone.settle()
        phone.noAttempt()
        machine.visible(false)
        machine.retryAfterChange(checkNotNull(machine.currentAttach))
        phone.settle()
        phone.noAttempt()
        machine.visible(true)
        machine.foreground()
        assertTrue(!phone.attemptNow().person)
    }

    @Test
    fun aSuccessfulChangeReplacesOnlyTheSameLiveSession() = phoneTest { phone ->
        phone.verifiedKey = hostKeyOf(ed25519Pair())
        val machine = phone.machine()
        phone.connected(machine)
        val first = checkNotNull(machine.currentAttach)
        machine.visible(false)
        machine.retryAfterChange(first)
        phone.settle()
        phone.noAttempt()
        machine.visible(true)
        machine.foreground()
        phone.attach(phone.attemptNow().also { assertTrue(!it.person) })
        phone.settle()
        machine.retryAfterChange(first)
        phone.settle()
        phone.noAttempt()
        assertEquals(1L, (machine.state.value as MachineState.Connected).connectionNumber)
    }

    private val starting = MachineState.Connecting(person = false, starting = true)

    private suspend fun FakePhone.changedWhileNotRunning(): MachineConnection {
        val machine = machine()
        machine.start()
        next().end(AttachResult.NotRunning)
        settle()
        assertEquals(MachineState.NotRunning(NOW + 1_000), machine.state.value)
        machine.expectStart()
        machine.retryAfterChange(null)
        return machine
    }

    @Test
    fun aServerThatWasJustStartedIsTriedEachSecondUntilItAnswers() = phoneTest { phone ->
        val machine = phone.changedWhileNotRunning()
        var attempt = phone.attemptNow()
        repeat(5) {
            assertEquals(starting, machine.state.value)
            attempt.end(AttachResult.NotRunning)
            phone.settle()
            assertEquals(starting, machine.state.value)
            attempt = phone.attemptAfter(1.seconds)
        }
        phone.attach(attempt)
        machine.reaches<MachineState.Connected>()
        phone.link.send(Bye("stopping", "The server is stopping"))
        machine.reaches<MachineState.Reconnecting>()
        phone.next().end(AttachResult.NotRunning)
        machine.reaches<MachineState.NotRunning>()
    }

    @Test
    fun aServerThatDoesNotStartWithinAMinuteIsNotRunning() = phoneTest { phone ->
        val machine = phone.changedWhileNotRunning()
        repeat(60) {
            phone.next().end(AttachResult.NotRunning)
            phone.settle()
            assertEquals(starting, machine.state.value)
        }
        phone.next().end(AttachResult.NotRunning)
        machine.reaches<MachineState.NotRunning>()
    }

    @Test
    fun aServerThatIsReplacedIsStartingOnceTheOldOneStops() = phoneTest { phone ->
        val machine = phone.machine()
        phone.connected(machine)
        machine.expectStart()
        phone.settle()
        phone.link.send(Bye("stopping", "The server is stopping"))
        machine.state.first { it == starting }
        phone.attach(phone.attemptAfter(1.seconds))
        machine.reaches<MachineState.Connected>()
    }

    @Test
    fun aFailedChangeAndEveryOtherFailureShowAtOnce() = phoneTest { phone ->
        val machine = phone.changedWhileNotRunning()
        phone.next().end(AttachResult.Failed("No luck."))
        assertEquals("No luck.", machine.reaches<MachineState.Failed>().message)
        machine.forgetStart()
        phone.next().end(AttachResult.NotRunning)
        machine.reaches<MachineState.NotRunning>()
    }

    @Test
    fun aChangeWithoutAnAttemptDoesNotEndAStateThatNeedsThePerson() = phoneTest { phone ->
        val machine = phone.machine()
        machine.start()
        phone.next().end(AttachResult.NeedsPerson(SignInNeeded))
        phone.settle()
        machine.expectStart()
        machine.retryAfterChange(null)
        phone.settle()
        phone.noAttempt()
        assertEquals(MachineState.NeedsPerson(SignInNeeded), machine.state.value)
    }
}
