package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Delay
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.InternalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Runs a task while its caller hands in the next one, as a second thread can. */
@OptIn(InternalCoroutinesApi::class)
private class DuringTheNext(private val tasks: TestDispatcher) :
    CoroutineDispatcher(), Delay by tasks {
    private var latest = Runnable {}

    override fun dispatch(context: CoroutineContext, block: Runnable) {
        val taken = AtomicBoolean()
        val once = Runnable { if (taken.compareAndSet(false, true)) block.run() }
        val before = latest
        latest = once
        tasks.dispatch(context, once)
        before.run()
    }
}

private object AsksAtOnce : SshConnection {
    override suspend fun signIn(user: String, handler: SignInHandler): SignInResult {
        assertEquals("secret", handler.password())
        return SignInResult.Success
    }

    override suspend fun run(command: String): SshCommand = error("Unexpected command")

    override suspend fun close(): Unit = error("Unexpected close")

    override fun abort(): Unit = error("Unexpected abort")
}

@OptIn(ExperimentalCoroutinesApi::class)
class SignInTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test
    fun aQuestionThatComesAtOnceDoesNotHoldUpTheSignIn() = runTest {
        AttachFixture(temporary).use { phone ->
            phone.prompts.onQuestion = { "secret" }
            val address = Address("10.0.0.7", 22)
            val signIn =
                SignIn(
                    phone.entry(address),
                    address,
                    person = true,
                    phone.keys,
                    phone.prompts,
                    AttachLimits(),
                )
            val failure =
                withContext(DuringTheNext(StandardTestDispatcher(testScheduler))) {
                    signIn.run(AsksAtOnce)
                }
            assertNull(failure)
            assertEquals(0, currentTime)
        }
    }
}
