package io.github.wilsonwan.whaleshark

/** How the thinking row shares its width. [slider] is the slider's width in pixels. */
internal data class ThinkingFit(
    val slider: Int,
    val namesDefault: Boolean,
    val below: Boolean = false,
)

/**
 * Fits the slider beside the text. The word "Default" goes first, then the slider gets narrower
 * down to [narrowest] a stop, and then it goes under the text. All sizes are in pixels.
 *
 * @param full the width of the widest text with the word "Default", with its gap to the slider
 * @param short the same without the word
 */
internal fun thinkingFit(
    room: Int,
    full: Int,
    short: Int,
    stops: Int,
    wide: Int,
    narrowest: Int,
): ThinkingFit {
    val least = stops * narrowest
    val usual = maxOf(wide, least)
    return when {
        full + usual <= room -> ThinkingFit(usual, namesDefault = true)
        short + usual <= room -> ThinkingFit(usual, namesDefault = false)
        short + least <= room -> ThinkingFit(room - short, namesDefault = false)
        else -> ThinkingFit(room, namesDefault = true, below = true)
    }
}

/** The stop nearest to [x] on a slider with one equal part for each stop. */
internal fun stopAt(x: Float, width: Int, stops: Int, rightToLeft: Boolean): Int {
    if (width <= 0) return 0
    val part = (x / width * stops).toInt().coerceIn(0, stops - 1)
    return if (rightToLeft) stops - 1 - part else part
}
