package io.github.wilsonwan.whaleshark

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class EndingAppTest {
    private fun workEnds(scope: (WhalesharkApp) -> CoroutineScope) {
        val app = RuntimeEnvironment.getApplication() as WhalesharkApp
        val started = CountDownLatch(1)
        var ended = false
        scope(app).launch(Dispatchers.IO) {
            started.countDown()
            while (isActive) Thread.sleep(1)
            Thread.sleep(100)
            withContext(NonCancellable + Dispatchers.Main) { ended = true }
        }
        assertTrue(started.await(10, TimeUnit.SECONDS))
        app.onTerminate()
        assertTrue(ended)
    }

    @Test fun theAppsWorkHasEndedWhenATestIsOver() = workEnds { it.scope }

    @Test fun theConnectionsWorkHasEndedWhenATestIsOver() = workEnds { it.machines.scope }
}
