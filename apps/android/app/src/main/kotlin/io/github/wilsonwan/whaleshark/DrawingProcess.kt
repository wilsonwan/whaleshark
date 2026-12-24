package io.github.wilsonwan.whaleshark

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.Process
import android.os.RemoteException
import io.github.wilsonwan.whaleshark.protocol.VisualEnd
import io.github.wilsonwan.whaleshark.protocol.VisualSeen
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** How long Android may take to start the process. */
private val startTime = 2.seconds
/** How long the process gets for one visual. It ends all but the painting by itself before that. */
private val paintTime = drawTime + answerTime + 500.milliseconds
private val lookEvery = 20.milliseconds
/** How long the process stays for another visual. */
private val restTime = 10.seconds

/**
 * The app's side of the process that draws visuals. Whatever a page does there, that process can be
 * ended. Used on the main thread, for one visual at a time.
 */
internal class DrawingProcess(
    private val context: Context,
    private val worker: CoroutineDispatcher,
) {
    private val main = Handler(Looper.getMainLooper())
    private val rested = Runnable { end() }
    private var link: Link? = null

    /** A process that does not start or is lost leaves a visual as time that runs out does. */
    suspend fun draw(order: VisualOrder): VisualSeen {
        main.removeCallbacks(rested)
        if (link?.lost == true) end()
        var seen = VisualSeen(order.dark, emptyList(), 0, VisualEnd.Fault.UNRESPONSIVE)
        var goesOn = false
        try {
            val service = withTimeoutOrNull(startTime) { start().service.await() }
            val link = link
            if (service != null && link != null)
                withTimeoutOrNull(paintTime) { goesOn = link.draw(service, order) { seen = it } }
        } finally {
            if (goesOn) main.postDelayed(rested, restTime.inWholeMilliseconds) else end()
        }
        return seen
    }

    /** Android makes a service wait that is wanted again before it saw the process end. */
    private suspend fun start(): Link {
        link?.let {
            return it
        }
        endProcess()
        while (processes().isNotEmpty()) delay(lookEvery)
        return Link().also { link = it }
    }

    private fun processes() =
        context.getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty().filter {
            it.processName == context.packageName + DRAWING_PROCESS
        }

    private fun end() {
        context.unbindService(link ?: return)
        link = null
        endProcess()
    }

    private fun endProcess() {
        for (process in processes()) Process.killProcess(process.pid)
    }

    private class Said(val what: Int, val answers: Boolean, val seen: Bundle)

    private inner class Link : ServiceConnection {
        val service = CompletableDeferred<Messenger?>()
        var lost = false
            private set

        private val said = Channel<Said>(Channel.UNLIMITED)
        private val app =
            Messenger(
                Handler(Looper.getMainLooper()) {
                    said.trySend(Said(it.what, it.arg1 == 1, it.data))
                    true
                }
            )

        init {
            val bound =
                context.bindService(
                    Intent(context, DrawingService::class.java),
                    this,
                    Context.BIND_AUTO_CREATE,
                )
            if (!bound) lose()
        }

        /** Returns whether the process can draw another. */
        suspend fun draw(
            service: Messenger,
            order: VisualOrder,
            seen: (VisualSeen) -> Unit,
        ): Boolean {
            val message = Message.obtain()
            message.data = withContext(worker) { order.bundle() }
            message.replyTo = app
            try {
                service.send(message)
            } catch (_: RemoteException) {
                return false
            }
            for (said in said) {
                seen(withContext(worker) { readSeen(said.seen, order) } ?: return false)
                if (said.what == PAINTED) return said.answers
            }
            return false
        }

        private fun lose() {
            lost = true
            service.complete(null)
            said.close()
        }

        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            service.complete(Messenger(binder))
        }

        override fun onServiceDisconnected(name: ComponentName) = lose()

        override fun onBindingDied(name: ComponentName) = lose()

        override fun onNullBinding(name: ComponentName) = lose()
    }
}
