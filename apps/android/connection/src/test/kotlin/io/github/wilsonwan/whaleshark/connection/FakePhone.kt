package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

const val NOW = 1_765_000_000_000L

class FakeSshLink(server: ScriptedServer) : SshConnection, SshCommand {
    override val stdout = Channel<ByteArray>(Channel.UNLIMITED)
    override val stderr = Channel<ByteArray>(Channel.UNLIMITED)
    val server = server.Link(out = { stdout.trySend(it) })
    var closed = 0
        private set

    override suspend fun signIn(user: String, handler: SignInHandler) = SignInResult.Success

    override suspend fun run(command: String) = this

    override suspend fun write(bytes: ByteArray) = server.receive(bytes)

    override suspend fun finishInput(): Unit = error("Unexpected EOF")

    override suspend fun awaitClose(): Unit = error("Unexpected channel close")

    override fun release(): Unit = error("Unexpected channel release")

    override suspend fun probe() = Unit

    override suspend fun exitStatus() = 0

    override fun abort() = Unit

    override suspend fun close() {
        closed++
    }
}

class FakeAttempt(val address: Address, val person: Boolean) {
    val outcome = CompletableDeferred<() -> AttachResult>()

    fun end(result: AttachResult.Failure) {
        outcome.complete { result }
    }
}

class FakePhone(
    private val test: TestScope,
    fixture: AttachFixture,
    learnedWays: LearnedWays? = null,
) {
    val job = SupervisorJob(test.backgroundScope.coroutineContext.job)
    val scope = CoroutineScope(test.backgroundScope.coroutineContext + job)
    val server = ScriptedServer()
    val attempts = Channel<FakeAttempt>(Channel.UNLIMITED)
    val links = mutableListOf<FakeSshLink>()
    var verifiedKey: HostKey? = null
    var vpnIsActive = false
    var shortening = 0.0
    var running = 0
        private set

    val keys = fixture.keys
    val hubWays = HubWays()
    private val parts =
        ConnectionParts(
            client = { _, _, _ -> error("The test attaches") },
            keys = fixture.keys,
            knownHosts = fixture.knownHosts,
            prompts = fixture.prompts,
            vpn = { vpnIsActive },
            log = fixture.log,
            appVersion = AttachFixture.APP_VERSION,
            phoneName = "Pixel 11",
            now = { now },
            random = { shortening },
            hubWays = hubWays,
            learnedWays = learnedWays,
            acceptsWay = { leadsElsewhere(it) { emptySet() } },
        )

    var now = NOW

    fun machine(vararg addresses: Address = arrayOf(HOME)) =
        machine(MachineEntry("machine-1", "Workbench", "me", addresses.toList()), scope)

    fun machine(entry: MachineEntry, scope: CoroutineScope): MachineConnection {
        val runsAt = mutableSetOf<Address>()
        return MachineConnection(entry, parts, scope, StandardTestDispatcher(test.testScheduler)) {
            address,
            person ->
            assertTrue("Two attempts at once to $address", runsAt.add(address))
            val attempt = FakeAttempt(address, person)
            running++
            try {
                attempts.send(attempt)
                Attachment(attempt.outcome.await()(), verifiedKey)
            } finally {
                runsAt -= address
                running--
            }
        }
    }

    fun attach(attempt: FakeAttempt, timeLeft: Duration = 30.seconds) {
        attempt.outcome.complete {
            val link = FakeSshLink(server)
            links.add(link)
            val carrier = AttachCarrier(scope, link, link, { "Workbench" }, AttachLimits()) {}
            carrier.start(ByteArray(0))
            link.server.greet()
            AttachResult.Attached(carrier, timeLeft)
        }
    }

    suspend fun connected(machine: MachineConnection): MachineState.Connected {
        machine.connect()
        attach(attempts.receive())
        return machine.reaches()
    }

    val link: ScriptedServer.Link
        get() = links.last().server

    fun noAttempt() = assertNull(attempts.tryReceive().getOrNull())

    suspend fun attemptNow(): FakeAttempt {
        settle()
        return checkNotNull(attempts.tryReceive().getOrNull()) { "No attempt runs" }
    }

    suspend fun attemptAfter(wait: Duration): FakeAttempt {
        delay(wait - 1.milliseconds)
        settle()
        noAttempt()
        delay(1.milliseconds)
        return attemptNow()
    }

    fun settle() = test.testScheduler.runCurrent()

    fun nothingIsOpen() {
        assertEquals(links.map { 1 }, links.map { it.closed })
        assertEquals(0, running)
    }

    fun cancel() = scope.cancel()

    suspend fun end() {
        cancel()
        settle()
        nothingIsOpen()
        assertEquals(0, job.children.count())
    }

    companion object {
        val HOME = Address("10.0.0.7", 22)
        val TAILNET = Address("100.101.102.103", 22)
    }
}

suspend inline fun <reified T : MachineState> MachineConnection.reaches(): T =
    state.first { it is T } as T
