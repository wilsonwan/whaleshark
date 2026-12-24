package io.github.wilsonwan.whaleshark

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import kotlinx.coroutines.Dispatchers
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowProcess

/** Stands in for Android, which runs [DrawingService] in another process. */
internal class DrawingEnd(context: Context) : ContextWrapper(context) {
    private val service = Robolectric.buildService(DrawingService::class.java).create()
    /** What the process answers with. Null for one that never comes up. */
    var binder: IBinder? = service.get().onBind(Intent())
    var starts = true
    var bound = 0
        private set

    lateinit var connection: ServiceConnection
        private set

    val name = ComponentName(context, DrawingService::class.java)

    /** Whether the process was ended since this was last asked. */
    val killed: Boolean
        get() = ShadowProcess.wasKilled(PID).also { ShadowProcess.clearKilledProcesses() }

    /** Whether Android lists the process as one that runs. */
    var running = false
        set(value) {
            field = value
            list(value)
        }

    private fun list(it: Boolean) {
        val own = RunningAppProcessInfo(packageName, PID + 1, null)
        val apart = RunningAppProcessInfo("$packageName:drawing", PID, null)
        shadowOf(getSystemService(ActivityManager::class.java))
            .setProcesses(if (it) listOf(own, apart) else listOf(own))
    }

    init {
        service.get().worker = Dispatchers.Unconfined
        ShadowProcess.clearKilledProcesses()
        list(false)
    }

    /** How long Android lists a process that was ended. */
    var endsIn = 0L

    override fun bindService(intent: Intent, connection: ServiceConnection, flags: Int): Boolean {
        assert(intent.component == name)
        assert(intent.extras == null)
        assert(!running)
        bound++
        running = starts
        this.connection = connection
        binder?.takeIf { starts }?.let { connection.onServiceConnected(name, it) }
        return starts
    }

    override fun unbindService(connection: ServiceConnection) {
        Handler(Looper.getMainLooper()).postDelayed({ running = false }, endsIn)
    }

    private companion object {
        const val PID = 4711
    }
}
