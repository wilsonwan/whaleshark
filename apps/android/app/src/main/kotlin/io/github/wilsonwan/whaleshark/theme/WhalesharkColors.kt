package io.github.wilsonwan.whaleshark.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

@Immutable
class WhalesharkColors
internal constructor(
    internal val dark: Boolean,
    private val overrides: Map<ColorToken, Color> = emptyMap(),
    internal val terminal: List<Int?> = emptyList(),
    redAndGreen: WhalesharkColors? = null,
    internal val italicComments: Boolean = false,
) {
    /**
     * The same theme with changes in red and green, for what is not a change and must keep its
     * colour.
     */
    internal val plain: WhalesharkColors = redAndGreen ?: this

    /** Whether the theme is the app's own, whatever the colours of changes are. */
    val original: Boolean
        get() = plain.overrides.isEmpty()

    operator fun get(token: ColorToken): Color =
        overrides[token] ?: if (dark) token.dark else token.light
}

val LocalWhalesharkColors =
    staticCompositionLocalOf<WhalesharkColors> {
        error("WhalesharkTheme provides WhalesharkColors")
    }
