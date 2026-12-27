package io.github.wilsonwan.whaleshark.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.R

/** The backgrounds that only the Android app has. The tokens hold every other colour. */
data class LookColors(
    /** Behind the sheet of a page. */
    val page: Color,
    val sheet: Color,
    /** The top edge of a sheet. Clear in the light theme. */
    val sheetLine: Color,
    /** A round button on the page background. */
    val button: Color,
    /** Something pressed or chosen, and other quiet fills. */
    val quiet: Color,
    /** The rows of a sheet that belong together. */
    val group: Color,
    /** A bar whose chosen part is raised, or null for the fill that other bars have. */
    val track: Color?,
    /** The chosen part of a bar. */
    val raised: Color,
    /** The message box at the bottom of a page. */
    val box: Color,
    val boxLine: Color,
    /** Behind the screen of a device, so that it stands apart from the app. */
    val stage: Color,
)

val LocalLookColors = staticCompositionLocalOf<LookColors> { error("no theme") }

@Composable
@ReadOnlyComposable
internal fun lookColors(dark: Boolean): LookColors {
    @Composable
    @ReadOnlyComposable
    fun pick(light: Int, night: Int) = colorResource(if (dark) night else light)
    return LookColors(
        page = pick(R.color.look_page_light, R.color.look_page_dark),
        sheet = pick(R.color.look_sheet_light, R.color.look_sheet_dark),
        sheetLine = pick(R.color.look_sheet_line_light, R.color.look_sheet_line_dark),
        button = pick(R.color.look_button_light, R.color.look_button_dark),
        quiet = pick(R.color.look_quiet_light, R.color.look_quiet_dark),
        group = pick(R.color.look_group_light, R.color.look_group_dark),
        track = if (dark) colorResource(R.color.look_track_dark) else null,
        raised = pick(R.color.look_raised_light, R.color.look_raised_dark),
        box = pick(R.color.look_box_light, R.color.look_box_dark),
        boxLine = pick(R.color.look_box_line_light, R.color.look_box_line_dark),
        stage = pick(R.color.look_stage_light, R.color.look_stage_dark),
    )
}

internal fun WhalesharkColors.look(dark: Boolean): LookColors {
    val colors = this
    return with(ColorTokens) {
        LookColors(
            page = colors[bgWindow],
            sheet = colors[bgSheet],
            sheetLine = if (dark) colors[borderSubtle] else Color.Transparent,
            button = colors[bgFillStrong],
            quiet = colors[bgWindowHover],
            group = colors[bgFill],
            track = if (dark) colors[barTrack] else null,
            raised = colors[bgFloat],
            box = colors[bgFill],
            boxLine = colors[borderSubtle],
            stage = colors[bgWindowChosen],
        )
    }
}

internal fun ColorScheme.with(look: LookColors) =
    copy(
        surfaceDim = look.page,
        surfaceBright = look.sheet,
        surfaceContainerLow = look.sheet,
        surfaceContainerHigh = look.quiet,
        surfaceContainerHighest = look.button,
    )

val pageTitle = TextStyle(fontWeight = FontWeight.Bold, fontSize = 30.sp, lineHeight = 36.sp)

internal val lookTypography =
    Typography().run {
        fun TextStyle.even() = copy(letterSpacing = 0.sp)
        Typography(
            displayLarge = displayLarge.even(),
            displayMedium = displayMedium.even(),
            displaySmall = displaySmall.even(),
            headlineLarge = headlineLarge.even(),
            headlineMedium = headlineMedium.even(),
            headlineSmall = headlineSmall.even(),
            titleLarge =
                titleLarge
                    .even()
                    .copy(
                        fontSize = 18.5.sp,
                        lineHeight = 24.sp,
                        fontWeight = FontWeight.Medium,
                    ),
            titleMedium = titleMedium.even(),
            titleSmall = titleSmall.even().copy(fontSize = 14.5.sp, lineHeight = 20.sp),
            bodyLarge = bodyLarge.even().copy(fontSize = 17.sp, lineHeight = 24.sp),
            bodyMedium = bodyMedium.even().copy(fontSize = 14.5.sp, lineHeight = 20.sp),
            bodySmall = bodySmall.even(),
            labelLarge = labelLarge.even(),
            labelMedium = labelMedium.even(),
            labelSmall = labelSmall.even(),
        )
    }

val sheetCorner = 34.dp
val menuCorner = 26.dp
val cardCorner = 24.dp
val rowCorner = 20.dp

internal val lookShapes =
    Shapes(
        extraSmall = RoundedCornerShape(14.dp),
        medium = RoundedCornerShape(rowCorner),
        large = RoundedCornerShape(cardCorner),
        extraLarge = RoundedCornerShape(sheetCorner),
    )
