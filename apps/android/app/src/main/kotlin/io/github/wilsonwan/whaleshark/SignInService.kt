package io.github.wilsonwan.whaleshark

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineConnections

/**
 * Runs while a sign-in to GitHub waits for its code to be used in a browser. Android otherwise
 * freezes a hidden app and closes its connections.
 */
class SignInService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val app = application as WhalesharkApp
        try {
            startForeground(
                SIGN_IN_ID,
                app.watch.notices.signingIn(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } catch (_: IllegalStateException) {
            stopSelf()
        }
        return START_NOT_STICKY
    }
}

/** Every member is called on the main thread. */
internal class SignInHold(
    private val context: Context,
    private val connections: () -> MachineConnections,
) {
    private val service = Intent(context, SignInService::class.java)
    private var holds = 0

    /** Keeps [connection] open while the app is hidden, until what it gives is called. */
    fun keep(connection: MachineConnection): () -> Unit {
        val release = connections().keep(connection)
        if (holds++ == 0)
            try {
                context.startService(service)
            } catch (_: IllegalStateException) {}
        return {
            release()
            if (--holds == 0) context.stopService(service)
        }
    }
}
