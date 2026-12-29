package io.github.wilsonwan.whaleshark.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider

@Composable
internal fun WhalesharkTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    colours: ColourThemes = ColourThemes(),
    content: @Composable () -> Unit,
) {
    val colors = colours[darkTheme]
    val look = if (colors.original) lookColors(darkTheme) else colors.look(darkTheme)
    CompositionLocalProvider(
        LocalWhalesharkColors provides colors,
        LocalLookColors provides look,
    ) {
        MaterialExpressiveTheme(
            colorScheme = tokenColorScheme(darkTheme, colors).with(look),
            motionScheme = MotionScheme.standard(),
            shapes = lookShapes,
            typography = lookTypography,
            content = content,
        )
    }
}

fun tokenColorScheme(
    dark: Boolean,
    colors: WhalesharkColors = WhalesharkColors(dark),
): ColorScheme {
    fun ColorToken.value() = colors[this]
    return with(ColorTokens) {
        ColorScheme(
            primary = accent.value(),
            onPrimary = accentFg.value(),
            primaryContainer = accentSoft.value(),
            onPrimaryContainer = accent.value(),
            inversePrimary = if (dark) accent.light else accent.dark,
            secondary = textMuted.value(),
            onSecondary = bgSheet.value(),
            secondaryContainer = bgFillStrong.value(),
            onSecondaryContainer = textPrimary.value(),
            tertiary = statusDone.value(),
            onTertiary = accentFg.value(),
            tertiaryContainer = colors.plain[diffAddBg],
            onTertiaryContainer = colors.plain[diffAddFg],
            background = bgSheet.value(),
            onBackground = textPrimary.value(),
            surface = bgFill.value(),
            onSurface = textPrimary.value(),
            surfaceVariant = bgFillStrong.value(),
            onSurfaceVariant = textMuted.value(),
            surfaceTint = accent.value(),
            inverseSurface = textPrimary.value(),
            inverseOnSurface = bgSheet.value(),
            error = statusError.value(),
            onError = accentFg.value(),
            errorContainer = colors.plain[diffDelBg],
            onErrorContainer = colors.plain[diffDelFg],
            outline = borderStrong.value(),
            outlineVariant = borderSubtle.value(),
            scrim = bgSheet.dark,
            surfaceBright = bgFloat.value(),
            surfaceDim = if (dark) bgSheet.value() else bgFill.value(),
            surfaceContainer = bgFillStrong.value(),
            surfaceContainerHigh = bgWindowHover.value(),
            surfaceContainerHighest = borderSubtle.value(),
            surfaceContainerLow = bgFill.value(),
            surfaceContainerLowest = bgSheet.value(),
            primaryFixed = accentSoft.light,
            primaryFixedDim = accentBorder.light,
            onPrimaryFixed = textPrimary.light,
            onPrimaryFixedVariant = accent.light,
            secondaryFixed = bgFillStrong.light,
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
