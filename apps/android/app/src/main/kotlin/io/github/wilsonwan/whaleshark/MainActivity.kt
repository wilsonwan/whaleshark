package io.github.wilsonwan.whaleshark

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent { WhalesharkTheme { FirstScreen(version = BuildConfig.VERSION_NAME) } }
    }
}
