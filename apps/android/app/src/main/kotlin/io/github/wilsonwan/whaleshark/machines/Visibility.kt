package io.github.wilsonwan.whaleshark.machines

import android.app.Activity
import android.app.Application
import android.os.Bundle

internal class StartedActivities(
    private val visible: () -> Unit,
    private val hidden: () -> Unit,
) {
    private var count = 0
    private var shown = false

    fun started() {
        count++
        if (shown) return
        shown = true
        visible()
    }

    fun stopped(comesBack: Boolean) {
        count--
        if (count > 0 || comesBack) return
        shown = false
        hidden()
    }
}

internal class VisibilityWatcher(
    private val application: Application,
    visible: () -> Unit,
    hidden: () -> Unit,
) : AutoCloseable {
    private val activities = StartedActivities(visible, hidden)
    private val callbacks =
        object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: Activity) = activities.started()

            override fun onActivityStopped(activity: Activity) =
                activities.stopped(comesBack = activity.isChangingConfigurations)

            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

            override fun onActivityResumed(activity: Activity) = Unit

            override fun onActivityPaused(activity: Activity) = Unit

            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

            override fun onActivityDestroyed(activity: Activity) = Unit
        }

    init {
        application.registerActivityLifecycleCallbacks(callbacks)
    }

    override fun close() = application.unregisterActivityLifecycleCallbacks(callbacks)
}
