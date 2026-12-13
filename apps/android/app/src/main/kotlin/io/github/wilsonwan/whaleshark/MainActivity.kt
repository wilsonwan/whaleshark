package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.*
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

    internal val watch
        get() = (application as WhalesharkApp).watch

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.opening()?.let(watch::tap)
    }

    override fun onResume() {
        super.onResume()
        (application as WhalesharkApp).shell.refreshPermission()
        watch.refresh()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) intent.opening()?.let(watch::tap)
        setContent {
            WhalesharkTheme {
                AttachmentPickers { ShellScreen((application as WhalesharkApp).shell) }
            }
        }
    }
}
