package io.github.wilsonwan.whaleshark

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat

/** Android moves an alarm of a sleeping phone by up to three quarters of this. */
private const val WAKE_AFTER = 8 * 60_000L

/** What is waited for ends sooner. This is for the case that it never does. */
private const val LONGEST_AWAKE = 60_000L

class HubService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        (application as WhalesharkApp).hub.promote({
            startForeground(HUB_ID, it, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        }) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
        return START_STICKY
    }
}

/** Runs when an alarm is due, and after the phone or the app was started anew. */
class HubWake : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action !in causes) return
        val result: PendingResult? = goAsync()
        (context.applicationContext as WhalesharkApp).hub.wake { result?.finish() }
    }

    companion object {
        internal const val DUE = "io.github.wilsonwan.whaleshark.HUB_DUE"
        private val causes =
            setOf(DUE, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)
    }
}

/** What following the hub needs of the phone. */
internal interface HubPhone {
    /** Whether Android lets the app use the network while the phone sleeps. */
    val exempt: Boolean

    /** Throws when Android does not let the app start a service now. */
    fun start()

    /** Has [HubOwner.wake] called once, in some minutes and also from deep sleep. */
    fun wakeLater()

    fun wakeNoMore()

    /** Keeps the phone awake until what it gives is called, or for a minute. */
    fun stayAwake(): () -> Unit
}

internal class AndroidHubPhone(private val context: Context) : HubPhone {
    private val power = context.getSystemService(PowerManager::class.java)
    private val alarms = context.getSystemService(AlarmManager::class.java)

    override val exempt
        get() = power.isIgnoringBatteryOptimizations(context.packageName)

    override fun start() {
        ContextCompat.startForegroundService(context, Intent(context, HubService::class.java))
    }

    private fun wake() =
        PendingIntent.getBroadcast(
            context,
            0,
            Intent(HubWake.DUE, null, context, HubWake::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )

    override fun wakeLater() =
        alarms.setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + WAKE_AFTER,
            wake(),
        )

    override fun wakeNoMore() = alarms.cancel(wake())

    override fun stayAwake(): () -> Unit {
        val lock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "whaleshark:hub")
        lock.setReferenceCounted(false)
        lock.acquire(LONGEST_AWAKE)
        return lock::release
    }
}
