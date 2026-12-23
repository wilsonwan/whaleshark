package io.github.wilsonwan.whaleshark

import android.app.Application
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class AddedConnectionsTest {
    private val io = Executors.newSingleThreadExecutor().asCoroutineDispatcher()

    @After fun stop() = io.close()

    private suspend fun reopened() =
        AddedConnections(
                CoroutineScope(io),
                RuntimeEnvironment.getApplication(),
                io,
            )
            .also { it.load() }

    @Test
    fun anAddedConnectionIsKnownAcrossAnOpeningUntilItIsRemoved() = runBlocking {
        reopened().apply {
            add("one")
            add("two")
        }
        val next = reopened()
        assertTrue(next.holds("one"))
        next.remove("one")
        val last = reopened()
        assertFalse(last.holds("one"))
        assertTrue(last.holds("two"))
    }
}
