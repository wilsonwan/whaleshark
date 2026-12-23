package io.github.wilsonwan.whaleshark

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.SystemClock
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineConnections
import kotlin.time.AbstractLongTimeSource
import kotlin.time.DurationUnit

/**
 * Runs while a sign-in waits for what the person does in a browser. Android otherwise freezes a
 * hidden app and closes its connections.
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

/** Counts on while the phone sleeps, as the time that a computer gives a sign-in does. */
internal object SleepingClock : AbstractLongTimeSource(DurationUnit.MILLISECONDS) {
    override fun read() = SystemClock.elapsedRealtime()
}

/**
 * Closes the browser page that lies over the app. Android allows this to a hidden app only while
 * its own screen is under that page, and otherwise does nothing.
 */
internal fun Context.comeToFront() =
    startActivity(
        Intent(this, MainActivity::class.java)
            .addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
            )
    )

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
