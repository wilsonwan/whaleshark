package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme

@Composable
internal fun CoverConversation() {
    val activity = LocalActivity.current as? MainActivity ?: return
    DisposableEffect(activity) {
        activity.covers++
        onDispose { activity.covers-- }
    }
}

class MainActivity : ComponentActivity() {
    internal var covers by mutableIntStateOf(0)
    internal val placeKeys = PlaceKeys()

    override fun dispatchKeyEvent(event: KeyEvent) =
        placeKeys.take(event) || super.dispatchKeyEvent(event)

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) placeKeys.leave()
    }

    internal val watch
        get() = (application as WhalesharkApp).watch

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.opening()?.let(watch::tap)
    }

    internal var readNotifications = { notificationState() }
    internal var launchSettings: (Intent) -> Unit = { startActivity(it) }
    internal var notifications by
        mutableStateOf(NotificationState(false, false, false, false, false))
        private set

    internal fun refreshNotifications() {
        notifications = readNotifications()
        watch.refresh()
        (application as WhalesharkApp).hub.refresh()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        (application as WhalesharkApp).lock.leaving()
    }

    override fun onStart() {
        super.onStart()
        (application as WhalesharkApp).lock.shown()
    }

    override fun onStop() {
        super.onStop()
        if (isChangingConfigurations) return
        val lock = (application as WhalesharkApp).lock
        lock.hidden()
        if (!getSystemService(PowerManager::class.java).isInteractive) lock.leaving()
    }

    override fun onResume() {
        super.onResume()
        (application as WhalesharkApp).shell.refreshPermission()
        (application as WhalesharkApp).lookForUpdates()
        refreshNotifications()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        val drafts = (application as WhalesharkApp).drafts
        outState.putString(HALF_ANSWERS, drafts.answers.save())
        outState.putString(HALF_WORK, drafts.work.save())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val drafts = (application as WhalesharkApp).drafts
        savedInstanceState?.getString(HALF_ANSWERS)?.let(drafts.answers::restore)
        savedInstanceState?.getString(HALF_WORK)?.let(drafts.work::restore)
        if (savedInstanceState == null) intent.opening()?.let(watch::tap)
        setContent {
            val app = application as WhalesharkApp
            if (!app.coloursReady) return@setContent
            WhalesharkTheme(colours = app.phone.colours) {
                LockGate((application as WhalesharkApp).lock) {
                    AttachmentPickers {
                        Column {
                            val affected = buildList {
                                if (app.drafts.background.failed) add("messages")
                                if (app.drafts.automations.background.failed) add("automations")
                                if (app.forgeForms.background.failed) add("GitHub forms")
                            }
                            if (affected.isNotEmpty()) {
                                Surface(Modifier.fillMaxWidth().statusBarsPadding()) {
                                    Warning(
                                        "Changes to ${affected.joinToString()} are only in memory. Trying to save again.",
                                        "draft-save-failed",
                                    )
                                }
                            }
                            WindowLayers { ShellScreen(app.shell) }
                        }
                    }
                    UpdateQuestion(
                        (application as WhalesharkApp).updates,
                        (application as WhalesharkApp).lock,
                    )
                    BuildQuestion(
                        (application as WhalesharkApp).builds,
                        (application as WhalesharkApp).lock,
                    )
                }
            }
        }
    }
}

private const val HALF_ANSWERS = "half-answers"
private const val HALF_WORK = "half-work"
