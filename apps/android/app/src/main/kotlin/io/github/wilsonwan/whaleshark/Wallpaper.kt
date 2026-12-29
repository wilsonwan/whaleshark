package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import io.github.wilsonwan.whaleshark.theme.ColourTheme
import io.github.wilsonwan.whaleshark.theme.RGB_BITS

internal data class WallpaperChoice(
    val selected: Boolean = false,
    val palette: ColourTheme? = null,
) {
    val active
        get() = if (selected) palette else null
}

internal fun Context.wallpaperScheme(dark: Boolean) =
    if (dark) dynamicDarkColorScheme(this) else dynamicLightColorScheme(this)

internal fun wallpaperPalette(dark: Boolean, scheme: (Boolean) -> ColorScheme?): ColourTheme? {
    val colours =
        try {
            scheme(dark)
        } catch (_: RuntimeException) {
            null
        } ?: return null
    fun Color.rgb() = toArgb() and RGB_BITS
    return ColourTheme(
        name = "Wallpaper",
        dark = dark,
        background = colours.surface.rgb(),
        surface = colours.surfaceContainer.rgb(),
        text = colours.onSurface.rgb(),
        accent = colours.primary.rgb(),
        border = colours.outline.rgb(),
    )
}
