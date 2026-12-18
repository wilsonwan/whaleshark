package io.github.wilsonwan.whaleshark.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/** Every design token in the current mode, unchanged by dynamic colour. */
@Immutable
class WhalesharkColors(private val dark: Boolean) {
    operator fun get(token: ColorToken): Color = if (dark) token.dark else token.light
}

val LocalWhalesharkColors =
    staticCompositionLocalOf<WhalesharkColors> {
        error("WhalesharkTheme provides WhalesharkColors")
    }
