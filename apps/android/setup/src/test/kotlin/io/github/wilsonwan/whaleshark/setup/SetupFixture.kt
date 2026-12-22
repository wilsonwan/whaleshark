package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.*
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TemporaryFolder

internal fun <T> RunResult<T>.success(): T =
    when (this) {
        is RunResult.Success -> value
        is RunResult.Failure -> error(message)
        is RunResult.Refused -> error("Refused $step")
    }

internal fun RunResult<*>.failure() = this as RunResult.Failure

internal fun RemoteCommand.input(): ByteArray {
    val bytes = stdin.readNBytes(16385)
    check(bytes.size in 1..16384)
    return bytes
}

abstract class SetupFixture {
    @get:Rule val temporary = TemporaryFolder()
    protected lateinit var server: TestSshServer
    protected lateinit var phone: AttachFixture
    protected lateinit var machine: MachineConnection

    @Before
    fun start() {
        phone = AttachFixture(temporary)
        server = TestSshServer()
        phone.pin(server)
        machine = newMachine()
    }

    protected fun newMachine() =
        MachineConnection(phone.entry(server.address), phone.parts(), phone.scope)

    protected fun loopback(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    protected class LaunchPause {
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()

        fun pause() {
            entered.complete(Unit)
            runBlocking { withTimeout(WAIT_SECONDS.seconds) { resume.await() } }
        }
    }

    protected suspend fun <T> connected(
        owner: MachineConnection = machine,
        required: VerifiedTarget? = null,
        release: ServerRelease? = fixtureRelease,
        gone: suspend (String) -> Boolean = { false },
        progress: (Step) -> Unit = {},
        block: suspend SetupRunner.() -> T,
    ): T {
        val result =
            owner.withSetup(false, required) { setup ->
                SetupRunner(setup, "box", release, gone, progress).block()
            }
        return (result as SetupResult.Completed).value
    }

    @After
    fun stop() {
        phone.close()
        server.awaitNoSessions()
        phone.awaitNothingRunning()
        server.close()
        phone.prompts.askedNothing()
    }
}
