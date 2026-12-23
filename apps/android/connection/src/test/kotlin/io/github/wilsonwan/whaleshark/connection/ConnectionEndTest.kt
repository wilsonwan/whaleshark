package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ConnectionEndTest {
    private val end = ConnectionEnd()

    private fun limited(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    @Test
    fun aRequestThatIsNeverAnsweredEndsWithTheConnection() = limited {
        val asked = CompletableDeferred<Unit>()
        val request =
            async(start = CoroutineStart.UNDISPATCHED) {
                thrown<IOException> {
                    end.cuts {
                        asked.complete(Unit)
                        awaitCancellation()
                    }
                }
            }
        asked.await()
        assertFalse(request.isCompleted)
        end.reach()
        request.await()
    }

    @Test
    fun aRequestAfterTheEndDoesNotWait() = limited {
        end.reach()
        thrown<IOException> { end.cuts { awaitCancellation() } }
    }

    @Test
    fun anAnswerAndAFailurePassThrough() = limited {
        assertEquals(7, end.cuts { 7 })
        thrown<IllegalStateException> { end.cuts { error("refused") } }
    }
}
