package io.github.wilsonwan.whaleshark

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme

class MainActivity : ComponentActivity() {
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
