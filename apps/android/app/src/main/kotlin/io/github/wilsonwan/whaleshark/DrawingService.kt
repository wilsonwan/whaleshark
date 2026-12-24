package io.github.wilsonwan.whaleshark

import android.app.AppComponentFactory
import android.app.Application
import android.app.Service
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.RemoteException
import android.webkit.WebView
import io.github.wilsonwan.whaleshark.connection.CannotDrawException
import io.github.wilsonwan.whaleshark.protocol.VisualSeen
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** What follows the package in the name of the process that draws visuals, as in the manifest. */
internal const val DRAWING_PROCESS = ":drawing"

/** What the process that draws says of a visual so far. */
internal const val MEASURED = 1
/** The last that it says of a visual. `arg1` is 1 when it can draw another. */
internal const val PAINTED = 2

/** Keeps the app out of the process that draws visuals: nothing that it starts runs there. */
class ProcessParts : AppComponentFactory() {
    override fun instantiateApplication(loader: ClassLoader, name: String): Application =
        application(Application.getProcessName(), loader, name)

    internal fun application(process: String, loader: ClassLoader, name: String): Application =
        if (process.endsWith(DRAWING_PROCESS)) Application()
        else super.instantiateApplication(loader, name)
}

/** Draws the visuals that the app sends, one at a time, in a process that does nothing else. */
class DrawingService : Service() {
    private val scope = MainScope()
    internal var worker: CoroutineDispatcher = Dispatchers.Default

    override fun onCreate() {
        super.onCreate()
        WebView.setDataDirectorySuffix("drawing")
    }

    override fun onBind(intent: Intent) =
        Messenger(
                Handler(Looper.getMainLooper()) {
                    val order = it.data
                    val app = it.replyTo
                    scope.launch { draw(order, app) }
                    true
                }
            )
            .binder

    private suspend fun draw(order: Bundle, app: Messenger) {
        val painted =
            try {
                paintVisual(this, readOrder(order), worker) { app.say(MEASURED, it) }
            } catch (_: CannotDrawException) {
                null
            }
        app.say(PAINTED, painted?.seen, painted?.answers == true)
    }

    private fun Messenger.say(what: Int, seen: VisualSeen?, answers: Boolean = true) {
        try {
            send(
                Message.obtain(null, what, if (answers) 1 else 0, 0, null).apply {
                    data = seen?.bundle()
                }
            )
        } catch (_: RemoteException) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
