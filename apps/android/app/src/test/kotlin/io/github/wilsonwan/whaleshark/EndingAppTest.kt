package io.github.wilsonwan.whaleshark

import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import androidx.compose.ui.platform.AndroidUiDispatcher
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
import org.robolectric.Shadows.shadowOf
import org.robolectric.util.ReflectionHelpers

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

    @Test
    fun composeGoesOnInATestAfterOneThatEndedBeforeItsWork() {
        val app = RuntimeEnvironment.getApplication() as EndingApp
        val compose = CoroutineScope(AndroidUiDispatcher.Main)
        compose.launch {}
        ReflectionHelpers.getField<Handler>(app.composeDispatcher(), "handler")
            .removeCallbacksAndMessages(null)
        Choreographer.getInstance().removeFrameCallback(app.composeWork())
        app.wakeCompose()
        var went = false
        compose.launch { went = true }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(went)
    }
}
