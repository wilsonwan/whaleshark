package io.github.wilsonwan.whaleshark

import android.os.Looper
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.job
import org.robolectric.Shadows.shadowOf

/** An app that has ended all the work it started when [onTerminate] returns. */
open class EndingApp : WhalesharkApp() {
    protected open fun runQueued() = shadowOf(Looper.getMainLooper()).idle()

    // Robolectric calls this after each test, before it takes the Android environment apart.
    override fun onTerminate() {
        super.onTerminate()
        val jobs = listOf(scope.coroutineContext.job, machines.scope.coroutineContext.job)
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        while (true) {
            runQueued()
            val running = jobs.filterNot { it.isCompleted }
            if (running.isEmpty()) return
            check(System.nanoTime() < deadline) {
                "The app's work did not end: ${running.flatMap { it.children }}"
            }
            Thread.sleep(1)
        }
    }
}
