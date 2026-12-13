package io.github.wilsonwan.whaleshark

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

    override fun onResume() {
        super.onResume()
        (application as WhalesharkApp).shell.refreshPermission()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            WhalesharkTheme {
                AttachmentPickers { ShellScreen((application as WhalesharkApp).shell) }
            }
        }
    }
}
