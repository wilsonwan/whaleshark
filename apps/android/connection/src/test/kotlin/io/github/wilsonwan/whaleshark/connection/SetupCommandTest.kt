package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import java.lang.management.ManagementFactory
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SetupCommandTest {
    @get:Rule val temporary = TemporaryFolder()
    private lateinit var phone: AttachFixture
    private val target =
        VerifiedTarget(
            Any(),
            MachineEntry("id", "name", "me", listOf(FakePhone.HOME)),
            FakePhone.HOME,
            HostKey("test", byteArrayOf(1)),
        )

    @Before
    fun start() {
        phone = AttachFixture(temporary)
        phone.knownHosts.trust(target.id, target.address, target.key)
    }

    @After fun stop() = phone.close()

    private enum class Stage {
        Open,
        Exec,
        Write,
        Eof,
        Stdout,
        Stderr,
        Status,
        Close,
    }

    private class Link(
        val stall: Stage? = null,
        val fail: Stage? = null,
        val failFirstAbort: Boolean = false,
    ) : SshConnection, SshCommand {
        val aborted = CompletableDeferred<Unit>()
        val paused = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        var code: Int? = 7
        var closes = 0
        var starts = 0
        var releases = 0
        var ends = 0
        val writes = mutableListOf<ByteArray>()
        override val stdout = Channel<ByteArray>(Channel.UNLIMITED)
        override val stderr = Channel<ByteArray>(Channel.UNLIMITED)

        private suspend fun at(stage: Stage) {
            if (stage == fail) throw IOException("peer text")
            if (stage == stall) {
                paused.complete(Unit)
                resume.await()
            }
        }

        override suspend fun signIn(user: String, handler: SignInHandler) =
            error("Already signed in")

        override suspend fun run(command: String): SshCommand? {
            assertEquals("sh -s", command)
            starts++
            at(Stage.Open)
            if (fail == Stage.Exec) return null
            at(Stage.Exec)
            return this
        }

        override suspend fun write(bytes: ByteArray) {
            at(Stage.Write)
            check(ends == 0)
            writes.add(bytes)
        }

        override suspend fun finishInput() {
            at(Stage.Eof)
            ends++
            if (stall != Stage.Stdout)
                stdout.close(if (fail == Stage.Stdout) IOException("output") else null)
            if (stall != Stage.Stderr)
                stderr.close(if (fail == Stage.Stderr) IOException("error") else null)
        }

        override suspend fun exitStatus(): Int? {
            at(Stage.Status)
            return code
        }

        override suspend fun probe() = error("No keep-alives")

        override suspend fun awaitClose() = at(Stage.Close)

        override fun release() {
            releases++
        }

        override fun abort() {
            if (aborted.complete(Unit) && failFirstAbort) throw IOException("abort failed")
        }

        override suspend fun close() {
            closes++
        }
    }

    private fun TestScope.setup(link: SshConnection, permitted: () -> Boolean = { true }) =
        SetupConnection(
            link,
            phone.knownHosts,
            target,
            emptyList(),
            coroutineContext.job,
            StandardTestDispatcher(testScheduler),
            permitted,
        )

    private suspend fun SetupConnection.step(
        input: ByteArray = byteArrayOf(1),
        limit: Duration = 15.minutes,
        check: () -> Unit = {},
    ) = run(input, limit, check, {}, {})

    @Test
    fun boundsAreCheckedBeforeOpeningAndInputIsCopiedBeforeSuspending() = runTest {
        val link = Link(stall = Stage.Open)
        val setup = setup(link)
        for (limit in
            listOf(
                Duration.ZERO,
                (-1).milliseconds,
                15.minutes + 1.milliseconds,
                Duration.INFINITE,
            )) {
            assertEquals(CommandResult.Invalid, setup.step(limit = limit))
        }
        assertEquals(CommandResult.Invalid, setup.step(ByteArray(16385)))
        assertEquals(0, link.starts)
        val input = ByteArray(16384) { it.toByte() }
        val expected = input.copyOf()
        val result = async { setup.step(input) }
        link.paused.await()
        input.fill(0)
        assertEquals(CommandResult.Busy, setup.step())
        assertEquals(1, link.starts)
        link.resume.complete(Unit)
        assertEquals(CommandResult.Exited(7), result.await())
        assertArrayEquals(expected, link.writes.single())
        assertEquals(1, link.ends)
        assertEquals(1, link.releases)
        assertFalse(link.aborted.isCompleted)
    }

    @Test
    fun timeoutAndCancellationAtEachWaitCloseTheSocketAndInvalidateTheHandle() = runTest {
        for (stage in Stage.entries) {
            val launched = stage != Stage.Open && stage != Stage.Exec
            for (cancel in listOf(false, true)) {
                val link = Link(stall = stage)
                val setup = setup(link)
                val result = async { setup.step() }
                delay(15.minutes - 1.milliseconds)
                assertFalse(stage.name, result.isCompleted)
                if (cancel) {
                    result.cancelAndJoin()
                    assertTrue(result.isCancelled)
                } else {
                    delay(2.milliseconds)
                    assertTrue(stage.name, result.isCompleted)
                    assertEquals(stage.name, CommandResult.TimedOut(launched), result.await())
                }
                assertTrue(link.aborted.isCompleted)
                assertEquals(if (launched) 1 else 0, link.releases)
                link.resume.complete(Unit)
                testScheduler.runCurrent()
                assertEquals(CommandResult.Closed, setup.step())
                assertEquals(1, link.starts)
                if (!launched || stage == Stage.Write) assertTrue(link.writes.isEmpty())
            }
        }
    }

    @Test
    fun refusalAndLossNeverExposePeerErrorsOrReuseAChannel() = runTest {
        for (stage in Stage.entries) {
            val link = Link(fail = stage)
            val setup = setup(link)
            val expected =
                if (stage == Stage.Open || stage == Stage.Exec) CommandResult.CouldNotStart
                else CommandResult.Interrupted(stage != Stage.Status)
            assertEquals(stage.name, expected, setup.step())
            assertTrue(link.aborted.isCompleted)
            assertEquals(CommandResult.Closed, setup.step())
            if (stage == Stage.Write) assertEquals(0, link.ends)
        }
        val absent = Link(stall = Stage.Status).apply { code = null }
        val result = async { setup(absent).step() }
        absent.paused.await()
        testScheduler.runCurrent()
        assertEquals(1, absent.ends)
        absent.resume.complete(Unit)
        assertEquals(CommandResult.Interrupted(true), result.await())
        assertTrue(absent.aborted.isCompleted)
    }

    @Test
    fun outputNeverRenewsTheDeadlineAndAnEarlyStatusDoesNotFinishTheCommand() = runTest {
        val link = Link(stall = Stage.Stderr)
        var received = 0
        val result = async { setup(link).run(byteArrayOf(), 1.seconds, {}, {}, { received++ }) }
        repeat(9) {
            delay(100.milliseconds)
            link.stderr.send(byteArrayOf(1))
            assertFalse(result.isCompleted)
        }
        delay(101.milliseconds)
        assertEquals(9, received)
        assertTrue(result.isCompleted)
        assertEquals(CommandResult.TimedOut(true), result.await())
        assertTrue(link.writes.isEmpty())
        assertEquals(1, link.ends)
    }

    @Test
    fun neitherDrainReadsAheadAndBothCanMakeProgressBeforeTheWrite() = runTest {
        val link = Link(stall = Stage.Write)
        val out = CompletableDeferred<Unit>()
        val err = CompletableDeferred<Unit>()
        val sizes = mutableListOf<Int>()
        var outstanding = 0
        suspend fun consume(bytes: ByteArray, release: CompletableDeferred<Unit>) {
            outstanding += bytes.size
            assertTrue(outstanding <= 32768)
            sizes.add(bytes.size)
            release.await()
            outstanding -= bytes.size
        }
        val result = async {
            setup(link)
                .run(byteArrayOf(1), 1.minutes, {}, { consume(it, out) }, { consume(it, err) })
        }
        link.paused.await()
        for (stream in listOf(link.stdout, link.stderr)) {
            stream.send(ByteArray(32769))
            stream.send(ByteArray(16384))
        }
        testScheduler.runCurrent()
        assertEquals(listOf(16384, 16384), sizes)
        assertEquals(32768, outstanding)
        err.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf(16384, 16384, 16384, 1, 16384), sizes)
        assertEquals(16384, outstanding)
        link.resume.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(result.isCompleted)
        assertEquals(0, link.releases)
        out.complete(Unit)
        assertEquals(CommandResult.Exited(7), result.await())
        assertEquals(0, outstanding)
        assertEquals(listOf(16384, 16384, 16384, 1, 16384, 16384, 1, 16384), sizes)
    }

    @Test
    fun lateStatusIsRequiredEvenWhenBothDrainsHaveFinished() = runTest {
        val link = Link(stall = Stage.Status)
        val result = async { setup(link).step() }
        link.paused.await()
        testScheduler.runCurrent()
        assertEquals(1, link.ends)
        assertFalse(result.isCompleted)
        assertEquals(0, link.releases)
        link.resume.complete(Unit)
        assertEquals(CommandResult.Exited(7), result.await())
    }

    @Test
    fun aChangedPinOrRefusedLaunchAfterExecSendsNeitherInputNorEof() = runTest {
        val reason = IllegalArgumentException("stale attempt")
        for (mode in listOf("refuse", "route removed", "pin changed")) {
            val link = Link(stall = Stage.Exec)
            var allowed = true
            val setup = setup(link) { allowed }
            val result = async { setup.step { throw reason } }
            link.paused.await()
            val other = HostKey("test", byteArrayOf(2))
            if (mode == "pin changed") phone.knownHosts.trust(target.id, target.address, other)
            if (mode == "route removed") allowed = false
            link.resume.complete(Unit)
            when (mode) {
                "pin changed" ->
                    assertEquals(
                        SetupResult.TargetLost(
                            NeedsPersonReason.HostKeyChanged(
                                target.address,
                                target.key.fingerprint,
                                other.fingerprint,
                            )
                        ),
                        result.await(),
                    )
                "route removed" -> assertEquals(SetupResult.TargetLost(), result.await())
                else -> {
                    val rejected = result.await() as CommandResult.Rejected
                    assertFalse(rejected.launched)
                    assertSame(reason, rejected.reason)
                }
            }
            assertTrue(link.writes.isEmpty())
            assertEquals(0, link.ends)
            assertEquals(1, link.releases)
            assertEquals(CommandResult.Closed, setup.step())
        }
    }

    @Test
    fun rejectionStopsABlockedWriterAndPreservesTheConsumersReason() = runTest {
        val reason = IllegalArgumentException("marker missing")
        for (stream in Stage.entries.filter { it == Stage.Stdout || it == Stage.Stderr }) {
            val link = Link(stall = Stage.Write)
            val setup = setup(link)
            val result = async {
                setup.run(byteArrayOf(2), 1.seconds, {}, { throw reason }, { throw reason })
            }
            link.paused.await()
            val source = if (stream == Stage.Stdout) link.stdout else link.stderr
            source.send(byteArrayOf(7))
            val rejected = result.await() as CommandResult.Rejected
            assertSame(reason, rejected.reason)
            assertTrue(rejected.launched)
            assertTrue(link.aborted.isCompleted)
            assertEquals(CommandResult.Closed, setup.step())
            assertEquals(0, link.ends)
        }
    }

    @Test
    fun launchAndPinChangesAreSerializedButTheWriteDoesNotHoldTheLock() = runTest {
        val link = Link(stall = Stage.Write)
        val setup = setup(link)
        val change = thread(start = false) { phone.knownHosts.forget(target.id, target.address) }
        val result = async {
            setup.step {
                val threads = ManagementFactory.getThreadMXBean()
                val owner = Thread.currentThread().threadId()
                fun waitingForPin(): Boolean {
                    val info = threads.getThreadInfo(change.threadId(), 1) ?: return false
                    val frame = info.stackTrace.firstOrNull() ?: return false
                    return info.threadState == Thread.State.BLOCKED &&
                        info.lockOwnerId == owner &&
                        frame.className == KnownHosts::class.java.name &&
                        frame.methodName == "forget"
                }
                change.start()
                val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS)
                while (change.isAlive && !waitingForPin() && System.nanoTime() < end) Thread.yield()
                assertTrue(waitingForPin())
            }
        }
        link.paused.await()
        change.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS))
        assertFalse(change.isAlive)
        assertEquals(null, phone.knownHosts.find(target.id, target.address))
        link.resume.complete(Unit)
        assertEquals(CommandResult.Exited(7), result.await())
        assertEquals(1, link.writes.size)
        assertEquals(
            SetupResult.TargetLost(NeedsPersonReason.HostKeyUnknown(target.address)),
            setup.step(),
        )
        assertEquals(1, link.writes.size)
    }

    @Test fun cancellingTheConsumerBeforeLaunchStopsTheCommand() = cancelOnOutput(false)

    @Test fun cancellingTheCallerBeforeLaunchStopsTheCommand() = cancelOnOutput(true)

    private fun cancelOnOutput(cancelCaller: Boolean) = runTest {
        val link = Link(stall = Stage.Status)
        val setup = setup(link)
        link.stdout.send(byteArrayOf(9))
        var launches = 0
        val result = async {
            val caller = coroutineContext.job
            setup.run(
                byteArrayOf(1),
                1.seconds,
                { launches++ },
                {
                    if (cancelCaller) caller.cancel()
                    else throw CancellationException("stop reading")
                },
                {},
            )
        }
        testScheduler.runCurrent()
        assertEquals(0, launches)
        assertTrue(result.isCancelled)
        assertTrue(result.isCompleted)
        assertTrue(link.writes.isEmpty())
        assertEquals(0, link.ends)
        assertEquals(1, link.releases)
        assertTrue(link.aborted.isCompleted)
        assertEquals(CommandResult.Closed, setup.step())
    }

    @Test
    fun aFailedAbortPreservesTheLaunchRejection() = runTest {
        val link = Link(failFirstAbort = true)
        val reason = IllegalStateException("no longer idle")
        val result = setup(link).step { throw reason } as CommandResult.Rejected
        assertSame(reason, result.reason)
        assertFalse(result.launched)
        assertTrue(link.aborted.isCompleted)
    }

    @Test
    fun aFailedAbortPreservesTheWriteInterruption() = runTest {
        val link = Link(fail = Stage.Write, failFirstAbort = true)
        assertEquals(CommandResult.Interrupted(true), setup(link).step())
        assertTrue(link.aborted.isCompleted)
    }

    @Test
    fun aSuccessfulCommandNeverAborts() = runTest {
        val link = Link(failFirstAbort = true)
        assertEquals(CommandResult.Exited(7), setup(link).step())
        assertFalse(link.aborted.isCompleted)
    }

    @Test
    fun losingTheExitStatusOnAbortPreservesTheLaunchRejection() = runTest {
        val link = Link(stall = Stage.Status).apply { code = null }
        val transport =
            object : SshConnection by link {
                override fun abort() {
                    link.abort()
                    link.resume.complete(Unit)
                    testScheduler.runCurrent()
                }
            }
        val reason = IllegalStateException("no longer idle")
        val result = setup(transport).step { throw reason } as CommandResult.Rejected
        assertSame(reason, result.reason)
        assertFalse(result.launched)
        assertTrue(link.writes.isEmpty())
    }

    @Test
    fun earlyOutputCanRejectTheCommandBeforeAnyInput() = runTest {
        val link = Link()
        link.stdout.send(byteArrayOf(9))
        val reason = IllegalArgumentException("unexpected output")
        val result =
            setup(link).run(byteArrayOf(1), 1.seconds, {}, { throw reason }, {})
                as CommandResult.Rejected
        assertSame(reason, result.reason)
        assertFalse(result.launched)
        assertTrue(link.writes.isEmpty())
        assertEquals(0, link.ends)
    }

    @Test
    fun timeoutDiscardsALateChannelAndRunsNoCallback() = runTest {
        val link = Link()
        val transport =
            object : SshConnection by link {
                override suspend fun run(command: String): SshCommand {
                    withContext(NonCancellable) { delay(2.seconds) }
                    return link
                }
            }
        val setup = setup(transport)
        assertEquals(
            CommandResult.TimedOut(false),
            setup.step(limit = 1.seconds) { error("late launch") },
        )
        assertEquals(1, link.releases)
        assertTrue(link.writes.isEmpty())
        assertEquals(0, link.ends)
    }

    @Test
    fun leavingTheBlockStopsAnOutstandingCallAndRepeatedCleanupIsSafe() = runTest {
        val link = Link(stall = Stage.Write)
        val setup = setup(link)
        val command = async { setup.step() }
        link.paused.await()
        setup.close()
        assertTrue(command.isCancelled)
        assertTrue(link.aborted.isCompleted)
        assertEquals(1, link.releases)
        assertEquals(0, link.ends)
        setup.close()
        assertEquals(1, link.closes)
        assertEquals(CommandResult.Closed, setup.step())
    }

    @Test
    fun aStoreFailureDoesNotLaunchOrExposeFileDetails() = runTest {
        val link = Link()
        val setup = setup(link)
        val store = temporary.root.resolve("hosts/known-hosts.json")
        store.writeText("broken")
        assertTrue(temporary.root.resolve("hosts/known-hosts.json.bad").mkdir())
        temporary.root.resolve("hosts/known-hosts.json.bad/occupied").writeText("test")
        val result = setup.step { error("launch") } as CommandResult.StoreFailed
        assertEquals(
            "This phone's stored host keys cannot be read or written.",
            result.failure.message,
        )
        assertTrue(link.writes.isEmpty())
        assertEquals(0, link.ends)
        assertEquals(1, link.closes)
        setup.close()
        assertEquals(1, link.closes)
    }

    @Test
    fun abortUnblocksAWriteThatCannotObserveCoroutineCancellation() = runTest {
        val link = Link()
        val blocked =
            object : SshCommand by link {
                override suspend fun write(bytes: ByteArray) {
                    withContext(NonCancellable) { link.aborted.await() }
                }
            }
        val transport =
            object : SshConnection by link {
                override suspend fun run(command: String) = blocked
            }
        val setup = setup(transport)
        assertEquals(CommandResult.TimedOut(true), setup.step(limit = 1.seconds))
        assertEquals(0, link.ends)
    }
}
