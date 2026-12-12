package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TestTimeSource
import kotlin.time.TimeSource
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachLimitsTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val address = Address("10.0.0.7", 22)
    private val hostKey = HostKey("ssh-ed25519", byteArrayOf(1, 2, 3))

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
        phone.knownHosts.trust("machine-1", address, hostKey)
    }

    @After
    fun stop() {
        phone.close()
    }

    private open inner class FakeSsh : SshClient, SshConnection, SshCommand {
        val stopped = CompletableDeferred<Unit>()
        var closed = 0

        override val stdout = Channel<ByteArray>(Channel.UNLIMITED)
        override val stderr = Channel<ByteArray>(Channel.UNLIMITED)

        protected suspend fun stop(): Nothing {
            stopped.complete(Unit)
            awaitCancellation()
        }

        override suspend fun connect(
            address: Address,
            hostKeyType: String?,
            trusts: (HostKey) -> Boolean,
        ): SshConnectResult =
            if (trusts(hostKey)) SshConnectResult.Connected(this)
            else SshConnectResult.HostKeyRefused

        override suspend fun signIn(user: String, handler: SignInHandler): SignInResult =
            SignInResult.Success

        override suspend fun run(command: String): SshCommand? = this

        override suspend fun write(bytes: ByteArray): Unit = stop()

        override suspend fun finishInput(): Unit = error("Unexpected EOF")

        override suspend fun awaitClose(): Unit = error("Unexpected channel close")

        override fun release(): Unit = error("Unexpected channel release")

        override suspend fun probe(): Unit = stop()

        override suspend fun exitStatus(): Int? = stop()

        override fun abort() = Unit

        override suspend fun close() {
            closed++
        }
    }

    private fun TestScope.attach(
        ssh: FakeSsh,
        person: Boolean,
        time: TimeSource = TimeSource.Monotonic,
    ): Deferred<AttachResult> {
        val attacher =
            Attacher(
                CoroutineScope(backgroundScope.coroutineContext),
                ssh,
                phone.keys,
                phone.knownHosts,
                phone.prompts,
                phone.log,
                AttachFixture.APP_VERSION,
                time = time,
            )
        return async { attacher.attachTo(phone.entry(address), address, person) }
    }

    private suspend fun Deferred<*>.completesAfter(limit: Duration) {
        delay(limit - 1.milliseconds)
        assertFalse(isCompleted)
        delay(2.milliseconds)
        assertTrue(isCompleted)
    }

    private suspend fun TestScope.givesUpAfter(
        limit: Duration,
        result: AttachResult,
        ssh: FakeSsh,
        person: Boolean = false,
        stopped: CompletableDeferred<Unit> = ssh.stopped,
    ) {
        val attempt = attach(ssh, person)
        stopped.await()
        attempt.completesAfter(limit)
        assertEquals(result, attempt.await())
    }

    @Test
    fun connectingTakesAtMost15Seconds() = runTest {
        val ssh =
            object : FakeSsh() {
                override suspend fun connect(
                    address: Address,
                    hostKeyType: String?,
                    trusts: (HostKey) -> Boolean,
                ) = stop()
            }
        givesUpAfter(
            15.seconds,
            AttachResult.Unreachable(address, UnreachableKind.TimeOut),
            ssh,
        )
    }

    @Test
    fun theHostKeyQuestionWaitsTwoMinutes() = runTest {
        phone.knownHosts.forget("machine-1", address)
        val asked = CompletableDeferred<Unit>()
        phone.prompts.onHostKey = {
            asked.complete(Unit)
            awaitCancellation()
        }
        givesUpAfter(
            2.minutes,
            AttachResult.NeedsPerson(NeedsPersonReason.HostKeyUnknown(address)),
            FakeSsh(),
            person = true,
            stopped = asked,
        )
    }

    private inner class StalledSignIn : FakeSsh() {
        override suspend fun signIn(user: String, handler: SignInHandler) = stop()
    }

    @Test
    fun aSignInTakesAtMost30SecondsInTheBackgroundAndTwoMinutesForThePerson() = runTest {
        val late = AttachResult.Failed("Signing in to Workbench took too long.")
        for ((person, limit) in listOf(false to 30.seconds, true to 2.minutes)) {
            val ssh = StalledSignIn()
            givesUpAfter(limit, late, ssh, person)
            assertEquals(1, ssh.closed)
        }
    }

    @Test
    fun aQuestionWaitsTwoMinutes() = runTest {
        val asked = CompletableDeferred<Unit>()
        phone.prompts.onQuestion = {
            asked.complete(Unit)
            awaitCancellation()
        }
        val ssh =
            object : FakeSsh() {
                override suspend fun signIn(user: String, handler: SignInHandler): SignInResult =
                    try {
                        handler.password()
                        SignInResult.Success
                    } catch (e: SignInStopped) {
                        SignInResult.Failed(e)
                    }
            }
        givesUpAfter(
            2.minutes,
            AttachResult.NeedsPerson(NeedsPersonReason.SignInNeeded),
            ssh,
            person = true,
            stopped = asked,
        )
    }

    @Test
    fun theSignInLimitStartsAgainAfterAnAnswerAndAfterANotice() = runTest {
        phone.prompts.onNotice = {}
        phone.prompts.onQuestion = {
            delay(100.seconds)
            "yes"
        }
        val ssh =
            object : FakeSsh() {
                override suspend fun signIn(user: String, handler: SignInHandler): SignInResult {
                    delay(100.seconds)
                    handler.banner("Almost there")
                    delay(100.seconds)
                    handler.password()
                    delay(100.seconds)
                    return SignInResult.Success
                }
            }
        ssh.stdout.send("WHALESHARK-ATTACH 1 ok\n".toByteArray())
        val result = attach(ssh, person = true).await()
        assertTrue("$result", result is AttachResult.Attached)
    }

    @Test
    fun aServerThatGoesSilentAfterAnAnswerIsGivenUpOnAfterTwoMinutes() = runTest {
        phone.prompts.onQuestion = { "yes" }
        val ssh =
            object : FakeSsh() {
                override suspend fun signIn(user: String, handler: SignInHandler): SignInResult {
                    handler.password()
                    stop()
                }
            }
        givesUpAfter(
            2.minutes,
            AttachResult.Failed("Signing in to Workbench took too long."),
            ssh,
            person = true,
        )
    }

    private inner class StalledCommand : FakeSsh() {
        val started = CompletableDeferred<Unit>()

        override suspend fun run(command: String): SshCommand? {
            started.complete(Unit)
            return this
        }
    }

    @Test
    fun theStatusLineMustComeWithin30Seconds() = runTest {
        val ssh = StalledCommand()
        givesUpAfter(
            30.seconds,
            AttachResult.Failed("Workbench did not answer within 30 seconds."),
            ssh,
            stopped = ssh.started,
        )
        assertEquals(1, ssh.closed)
    }

    @Test
    fun theProtocolGetsWhatTheStatusLineLeftOfThe30Seconds() = runTest {
        val time = TestTimeSource()
        val ssh =
            object : FakeSsh() {
                override suspend fun signIn(user: String, handler: SignInHandler): SignInResult {
                    time += 9.seconds
                    return SignInResult.Success
                }

                override suspend fun run(command: String): SshCommand {
                    time += 12.seconds
                    return this
                }
            }
        ssh.stdout.send("WHALESHARK-ATTACH 1 ok\n".toByteArray())
        val result = attach(ssh, person = false, time).await()
        assertEquals(18.seconds, (result as AttachResult.Attached).timeLeft)
    }

    @Test
    fun aServerThatNeverStartsTheCommandIsGivenUpOnAfter30Seconds() = runTest {
        val ssh =
            object : FakeSsh() {
                override suspend fun run(command: String) = stop()
            }
        givesUpAfter(
            30.seconds,
            AttachResult.Failed("Workbench did not answer within 30 seconds."),
            ssh,
        )
        assertEquals(1, ssh.closed)
    }

    @Test
    fun cancellingAnAttemptClosesItsConnection() = runTest {
        val signingIn = StalledSignIn()
        val waiting = StalledCommand()
        for ((ssh, reached) in listOf(signingIn to signingIn.stopped, waiting to waiting.started)) {
            val attempt = attach(ssh, person = false)
            reached.await()
            attempt.cancelAndJoin()
            assertEquals(1, ssh.closed)
        }
    }

    private suspend fun TestScope.attached(ssh: FakeSsh): AttachCarrier {
        ssh.stdout.send("WHALESHARK-ATTACH 1 ok\n".toByteArray())
        return (attach(ssh, person = false).await() as AttachResult.Attached).carrier
    }

    @Test
    fun aLinkThatIsDeadFromTheStartEndsAfter45Seconds() = runTest {
        val carrier = attached(FakeSsh())
        val end = async { carrier.awaitEnd() }
        end.completesAfter(45.seconds)
        assertEquals(CarrierEndReason.NoKeepAliveAnswer, end.await().reason)
    }

    @Test
    fun aLinkEnds45SecondsAfterItsLastAnswerHoweverLateThatCame() = runTest {
        val answered = CompletableDeferred<Unit>()
        val ssh =
            object : FakeSsh() {
                override suspend fun probe() {
                    if (answered.isCompleted) stop()
                    delay(7.seconds)
                    answered.complete(Unit)
                }
            }
        val carrier = attached(ssh)
        val end = async { carrier.awaitEnd() }
        answered.await()
        end.completesAfter(45.seconds)
        assertEquals(CarrierEndReason.NoKeepAliveAnswer, end.await().reason)
    }

    @Test
    fun anAnswerWithin45SecondsOfTheLastStartsTheCountAgain() = runTest {
        var probes = 0
        val ssh =
            object : FakeSsh() {
                override suspend fun probe() {
                    probes++
                    delay(29.seconds)
                }
            }
        val carrier = attached(ssh)
        delay(10.minutes)
        assertTrue("$probes", probes > 5)
        carrier.close()
        assertEquals(CarrierEndReason.Closed, carrier.awaitEnd().reason)
    }

    @Test
    fun exactly32MebibytesMayWaitToBeSent() = runTest {
        val ssh = FakeSsh()
        val carrier = attached(ssh)
        repeat(32) { carrier.write(ByteArray(1024 * 1024)) }
        ssh.stopped.await()
        assertFalse(carrier.incoming.tryReceive().isClosed)
        carrier.write(ByteArray(1))
        assertEquals(CarrierEndReason.WriteQueueFull, carrier.awaitEnd().reason)
        assertEquals(1, ssh.closed)
    }
}
