package io.github.wilsonwan.whaleshark

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.launch

internal data class NotificationState(
    val allowed: Boolean,
    val granted: Boolean,
    val rationale: Boolean,
    val exempt: Boolean,
    val restricted: Boolean,
    val manufacturer: String = Build.MANUFACTURER,
)

@SuppressLint("BatteryLife") // The APK ships through project releases outside the Play Store.
private fun batteryRequest(uri: Uri) =
    Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, uri)

internal enum class SettingsPage {
    Notifications,
    Battery,
    Installs,
    App;

    fun open(app: String, launch: (Intent) -> Unit): Boolean {
        val uri = Uri.fromParts("package", app, null)
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, uri)
        val choices =
            when (this) {
                Notifications ->
                    listOf(
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, app),
                        details,
                    )
                Battery ->
                    listOf(
                        batteryRequest(uri),
                        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
                        details,
                    )
                Installs -> listOf(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, uri), details)
                App -> listOf(details)
            }
        return choices.any {
            try {
                launch(it)
                true
            } catch (_: ActivityNotFoundException) {
                false
            } catch (_: SecurityException) {
                false
            }
        }
    }
}

internal fun MainActivity.notificationState() =
    NotificationState(
        watch.notices.allowed,
        watch.notices.granted,
        shouldShowRequestPermissionRationale(android.Manifest.permission.POST_NOTIFICATIONS),
        getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName),
        getSystemService(ActivityManager::class.java).isBackgroundRestricted,
    )

@Composable
internal fun NotificationScreen(
    activity: MainActivity,
    initial: Boolean,
    refusal: Refusal?,
    back: (() -> Unit)?,
) {
    val watch = activity.watch
    val state = activity.notifications
    val saved = watch.setup ?: return
    val displayed by rememberSaveable { mutableStateOf(refusal ?: watch.unseen) }
    val asked = watch.flags?.asked == true
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    var manual by rememberSaveable { mutableStateOf(false) }
    fun open(page: SettingsPage) {
        manual = !page.open(activity.packageName, activity.launchSettings)
        if (manual) scope.launch { scroll.scrollTo(0) }
    }
    Page(if (initial) "Notifications in the background" else "Notifications", back) {
        Column(
            Modifier.verticalScroll(scroll).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (manual)
                Text(
                    "Open Android Settings and find Whaleshark under Apps.",
                    color = MaterialTheme.colorScheme.error,
                )
            if (!initial)
                displayed?.let { event ->
                    val date = DateFormat.getDateTimeInstance().format(Date(event.time))
                    Text(
                        "Android could not start background watching on $date. Check background use."
                    )
                    LaunchedEffect(event) { watch.acknowledge(event) }
                }
            Text(
                "Whaleshark can notify you about sessions it has seen working or waiting for you. It keeps those connections open in the background. A new turn on a connection that is off cannot wake the app."
            )
            Text("1. Notifications", style = MaterialTheme.typography.titleMedium)
            if (state.allowed) Text("Done")
            else {
                if (asked || state.granted)
                    Text(
                        "Notifications are off. Whaleshark will not tell you when a session needs you while the app is closed."
                    )
                if (!state.granted && (!asked || state.rationale))
                    Action("Allow notifications", "request-notifications", look = Look.FILLED) {
                        watch.explain.value = true
                    }
            }
            Text("Manage individual notification channels in Notification settings.")
            Action("Notification settings", "notification-settings") {
                open(SettingsPage.Notifications)
            }
            Text("2. Background use", style = MaterialTheme.typography.titleMedium)
            Text(
                "Without this, Android may cut the connection while the phone is idle, and notifications come late or not at all."
            )
            if (state.exempt) Text("Done")
            else
                Action("Allow background use", "allow-background", look = Look.FILLED) {
                    open(SettingsPage.Battery)
                }
            if (state.restricted)
                Text("Android restricts background use. Open Whaleshark to start watching.")
            val samsung = state.manufacturer.equals("samsung", ignoreCase = true)
            if (samsung) {
                Text("3. Samsung sleep lists", style = MaterialTheme.typography.titleMedium)
                Text(
                    "Open Settings › Battery › Background usage limits. Battery may be under Device care. Remove Whaleshark from Sleeping apps or Deep sleeping apps, then add it to Never auto sleeping apps (also called Never sleeping apps)."
                )
                Text("Whaleshark cannot check this setting.")
                if (saved.samsung) Text("You marked this as done.")
                else
                    Action("I've done this", "samsung-done") {
                        watch.updateSetup { copy(samsung = true) }
                    }
            }
            if (samsung || state.restricted)
                Action("Open app settings", "app-settings") { open(SettingsPage.App) }
            if (initial && back != null) {
                Action("Finish", "finish-setup", look = Look.FILLED, onClick = back)
                Action("Skip", "skip-setup", onClick = back)
            }
        }
    }
}

@Composable
internal fun NotificationLine(activity: MainActivity, open: (Refusal?) -> Unit) {
    val watch = activity.watch
    val saved = watch.setup ?: return
    val state = activity.notifications
    val refusal = watch.unseen
    if (refusal != null)
        SlimLine(
            "Android could not start background watching.",
            "Details",
            "refusal-details",
            LineIcons.bell,
            dismiss = { watch.acknowledge(refusal) },
            dismissTag = "refusal-dismiss",
        ) {
            open(refusal)
        }
    else if (saved.shown && !saved.hidden && watch.watching && (!state.allowed || !state.exempt))
        SlimLine(
            "Notifications in the background are not set up.",
            "Set up",
            "notification-setup",
            LineIcons.bell,
            dismiss = { watch.updateSetup { copy(hidden = true) } },
            dismissTag = "hide-setup",
        ) {
            open(null)
        }
}
