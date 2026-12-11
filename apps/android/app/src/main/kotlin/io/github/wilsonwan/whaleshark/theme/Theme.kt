package io.github.wilsonwan.whaleshark.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext

@Composable
fun WhalesharkTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = true,
    content: @Composable () -> Unit,
) {
    val colorScheme =
        when {
            !dynamicColor -> tokenColorScheme(darkTheme)
            darkTheme -> dynamicDarkColorScheme(LocalContext.current)
            else -> dynamicLightColorScheme(LocalContext.current)
        }
    CompositionLocalProvider(LocalWhalesharkColors provides WhalesharkColors(darkTheme)) {
        MaterialExpressiveTheme(colorScheme = colorScheme, content = content)
    }
}

fun tokenColorScheme(dark: Boolean): ColorScheme {
    fun ColorToken.value() = if (dark) this.dark else light
    return with(ColorTokens) {
        ColorScheme(
            primary = accent.value(),
            onPrimary = accentFg.value(),
            primaryContainer = accentSoft.value(),
            onPrimaryContainer = accent.value(),
            inversePrimary = if (dark) accent.light else accent.dark,
            secondary = textMuted.value(),
            onSecondary = bgCanvas.value(),
            secondaryContainer = bgSurface2.value(),
            onSecondaryContainer = textPrimary.value(),
            tertiary = statusDone.value(),
            onTertiary = accentFg.value(),
            tertiaryContainer = diffAddBg.value(),
            onTertiaryContainer = diffAddFg.value(),
            background = bgCanvas.value(),
            onBackground = textPrimary.value(),
            surface = bgSurface.value(),
            onSurface = textPrimary.value(),
            surfaceVariant = bgSurface2.value(),
            onSurfaceVariant = textMuted.value(),
            surfaceTint = accent.value(),
            inverseSurface = textPrimary.value(),
            inverseOnSurface = bgCanvas.value(),
            error = statusError.value(),
            onError = accentFg.value(),
            errorContainer = diffDelBg.value(),
            onErrorContainer = diffDelFg.value(),
            outline = borderStrong.value(),
            outlineVariant = borderSubtle.value(),
            scrim = bgCanvas.dark,
            surfaceBright = bgElevated.value(),
            surfaceDim = bgSurface.value(),
            surfaceContainer = bgSurface2.value(),
            surfaceContainerHigh = bgHover.value(),
            surfaceContainerHighest = borderSubtle.value(),
            surfaceContainerLow = bgSurface.value(),
            surfaceContainerLowest = bgCanvas.value(),
            primaryFixed = accentSoft.light,
            primaryFixedDim = accentBorder.light,
            onPrimaryFixed = textPrimary.light,
            onPrimaryFixedVariant = accent.light,
            secondaryFixed = bgSurface2.light,
            secondaryFixedDim = borderStrong.light,
            onSecondaryFixed = textPrimary.light,
            onSecondaryFixedVariant = textMuted.light,
            tertiaryFixed = diffAddBg.light,
            tertiaryFixedDim = statusDone.dark,
            onTertiaryFixed = textPrimary.light,
            onTertiaryFixedVariant = diffAddFg.light,
        )
    }
}
