package io.github.wilsonwan.whaleshark

import android.os.Looper
import android.view.Choreographer
import androidx.compose.ui.platform.AndroidUiDispatcher
import androidx.core.content.FileProvider
import java.util.concurrent.TimeUnit
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.job
import org.robolectric.Shadows.shadowOf
import org.robolectric.util.ReflectionHelpers

/** An app that has ended all the work it started when [onTerminate] returns. */
open class EndingApp : WhalesharkApp() {
    override fun onCreate() {
        wakeCompose()
        super.onCreate()
    }

    protected open fun runQueued() = shadowOf(Looper.getMainLooper()).idle()

    // Robolectric calls this after each test, before it takes the Android environment apart.
    override fun onTerminate() {
        super.onTerminate()
        endWork()
        forgetSharedFolders()
    }

    private fun endWork() {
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

    // Compose's dispatcher lives as long as the process and posts nothing while a post of its own
    // is outstanding. Robolectric drops the posts that are left when a test ends.
    internal fun wakeCompose() = composeWork().doFrame(System.nanoTime())

    internal fun composeDispatcher() =
        checkNotNull(AndroidUiDispatcher.Main[ContinuationInterceptor])

    internal fun composeWork() =
        ReflectionHelpers.getField<Choreographer.FrameCallback>(
            composeDispatcher(),
            "dispatchCallback",
        )

    // FileProvider keeps the folders of the first app of a process, and each test has its own.
    private fun forgetSharedFolders() =
        ReflectionHelpers.getStaticField<MutableMap<*, *>>(FileProvider::class.java, "sCache")
            .clear()
}
