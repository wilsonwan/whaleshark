package io.github.wilsonwan.whaleshark.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

@Immutable
class WhalesharkColors(
    internal val dark: Boolean,
    private val overrides: Map<ColorToken, Color> = emptyMap(),
    internal val terminal: List<Int?> = emptyList(),
) {
    val original
        get() = overrides.isEmpty()

    operator fun get(token: ColorToken): Color =
        overrides[token] ?: if (dark) token.dark else token.light
}

val LocalWhalesharkColors =
    staticCompositionLocalOf<WhalesharkColors> {
        error("WhalesharkTheme provides WhalesharkColors")
    }
