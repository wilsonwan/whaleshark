package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.Color
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private fun MissionColor.tokens(): Pair<ColorToken, ColorToken> =
    with(ColorTokens) {
        when (this@tokens) {
            MissionColor.GREY -> lookGrey to lookGreySoft
            MissionColor.RED -> lookRed to lookRedSoft
            MissionColor.ORANGE -> lookOrange to lookOrangeSoft
            MissionColor.BROWN -> lookBrown to lookBrownSoft
            MissionColor.GREEN -> lookGreen to lookGreenSoft
            MissionColor.TEAL -> lookTeal to lookTealSoft
            MissionColor.BLUE -> lookBlue to lookBlueSoft
            MissionColor.PURPLE -> lookPurple to lookPurpleSoft
            MissionColor.PINK -> lookPink to lookPinkSoft
        }
    }

/** For an icon. */
internal val MissionColor.strong: Color
    @Composable get() = LocalWhalesharkColors.current[tokens().first]

/** For an area that text stands on. */
internal val MissionColor.soft: Color
    @Composable get() = LocalWhalesharkColors.current[tokens().second]

internal val MissionColor.label
    get() = wire.replaceFirstChar(Char::uppercase)

/** The colour of the project that the session [id] belongs to. */
internal fun DirectorySnapshot.missionColor(id: String) =
    missionOf(id)?.let { mission(it.mission) }?.color

/** The colour of the project whose conversation this is. */
internal val LocalMissionColor = compositionLocalOf<MissionColor?> { null }
