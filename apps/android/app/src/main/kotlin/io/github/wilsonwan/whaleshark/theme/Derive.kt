package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlin.math.pow
import kotlin.math.roundToInt

private val linear =
    DoubleArray(256) {
        val c = it / 255.0
        if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
    }

private fun Int.level() =
    0.2126 * linear[this shr 16] +
        0.7152 * linear[(this shr 8) and 255] +
        0.0722 * linear[this and 255]

private fun Int.mix(to: Int, amount: Double): Int {
    fun channel(shift: Int): Int {
        val start = (this shr shift) and 255
        val end = (to shr shift) and 255
        return (start + (end - start) * amount).roundToInt() shl shift
    }
    return channel(16) or channel(8) or channel(0)
}

private inline fun Int.adjust(to: Int, passes: (Int) -> Boolean): Int {
    if (passes(this)) return this
    var low = 0.0
    var high = 1.0
    repeat(16) {
        val mid = (low + high) / 2
        if (passes(mix(to, mid))) high = mid else low = mid
    }
    return mix(to, high)
}

private fun Int.readable(to: Int, ground: Double, minimum: Double = 4.5) =
    adjust(to) {
        if (to == 0) (ground + 0.05) / (it.level() + 0.05) >= minimum
        else (it.level() + 0.05) / (ground + 0.05) >= minimum
    }

internal fun terminalInk(value: Int, background: Int): Int {
    val level = background.level()
    val other = value.level()
    if ((maxOf(level, other) + 0.05) / (minOf(level, other) + 0.05) >= 4.5) return value
    return value.readable(if (level >= 0.175) 0 else RGB_BITS, level)
}

private val markGrounds =
    with(ColorTokens) {
        listOf(
            bgWindow,
            bgSheet,
            bgFloat,
            bgWindowHover,
            bgWindowChosen,
            bgFill,
            bgFillStrong,
            barTrack,
            accentSoft,
        )
    }

/**
 * A [colour] a person chose, as six hexadecimal digits after a sign, as a mark in it is drawn: made
 * darker in the light theme and lighter in the dark one, only as far as it takes to stand out from
 * every ground.
 */
internal fun WhalesharkColors.mark(colour: String, look: LookColors): Color {
    val grounds =
        markGrounds.map { this[it] } +
            with(look) { listOfNotNull(page, sheet, button, quiet, group, track, raised, box) }
    val levels = grounds.map { (it.toArgb() and RGB_BITS).level() }
    return colour
        .drop(1)
        .toInt(16)
        .readable(if (dark) RGB_BITS else 0, if (dark) levels.max() else levels.min(), 3.0)
        .color()
}

internal fun WhalesharkColors.terminalPalette(ground: Color): List<Color> {
    val background = ground.toArgb() and RGB_BITS
    val text = plain[ColorTokens.textPrimary].toArgb() and RGB_BITS
    return ColorTokens.entries
        .filter { it.cssName.startsWith("--ansi-") }
        .mapIndexed { index, token ->
            if (dark && token == ColorTokens.ansiBlack)
                return@mapIndexed plain[ColorTokens.bgWindow]
            if (!dark && token == ColorTokens.ansiWhite)
                return@mapIndexed plain[ColorTokens.textMuted]
            val value = terminal.getOrNull(index) ?: token.rgb(dark).mix(text, 0.08)
            terminalInk(value, background).color()
        }
}

private val foreground =
    Regex(
        "--(github-|ultracode-|syn-|status-(working|done|error|appr-badge-fg)|highlight-icon|diff-(add|del|hunk)-fg)"
    )
private val chart = Regex("--(chart-|time-|usage-|look-\\w+$)")
private val softLook = Regex("(--look-\\w+)-soft")

/** The tokens of added and removed lines that other tokens stand in for. */
private val blueForAdded =
    with(ColorTokens) {
        mapOf(
            diffAddBg to diffBlueBg,
            diffAddFg to diffBlueFg,
            diffAddWord to diffBlueWord,
            diffDelBg to diffOrangeBg,
            diffDelFg to diffOrangeFg,
            diffDelWord to diffOrangeWord,
        )
    }

internal fun derive(
    theme: ColourTheme,
    changes: ChangeColours = ChangeColours.RED_GREEN,
): Map<ColorToken, Color> =
    with(ColorTokens) {
        val dark = theme.dark
        val stands = if (changes == ChangeColours.BLUE_ORANGE) blueForAdded else emptyMap()
        fun ColorToken.rgb() = (stands[this] ?: this).rgb(dark)
        val pair = stands.mapValues { it.key.rgb() }
        if (presets.first { it.dark == dark } === theme) return pair.mapValues { it.value.color() }
        val ink = if (dark) RGB_BITS else 0
        val paper = if (dark) 0 else RGB_BITS
        fun worst(values: List<Int>) =
            if (dark) values.maxOf { it.level() } else values.minOf { it.level() }
        fun combine(a: Double, b: Double) = if (dark) maxOf(a, b) else minOf(a, b)
        val faintest =
            worst(
                listOf(statusApprBadgeFg, statusWorking, statusDone, statusError).map {
                    ink.mix(it.rgb(), 0.25)
                }
            )
        fun ground(value: Int) = value.readable(paper, faintest)
        fun hover(value: Int) = ground(value.mix(ink, 0.07))
        fun reserve(value: Int) = value.readable(paper, faintest, 4.5 * 1.2)
        fun fill(value: Int) = ground(value.mix(ink, 0.045))
        fun strong(value: Int) = ground(value.mix(ink, 0.09))
        fun controlLimit(surface: Int, text: Int, sidebar: Int): Double {
            val normal = fill(surface)
            val controls =
                if (dark)
                    listOf(normal, strong(surface), normal.mix(text, 0.08), sidebar.mix(text, 0.08))
                else listOf(normal, strong(surface), surface)
            return worst(controls.map { it.mix(text, if (dark) 0.12 else 0.07) })
        }
        fun controlsReadable(surface: Int, text: Int, sidebar: Int): Boolean {
            val level = controlLimit(surface, text, sidebar)
            return if (dark) (text.level() + 0.05) / (level + 0.05) >= 4.5
            else (level + 0.05) / (text.level() + 0.05) >= 4.5
        }
        val surface = reserve(theme.surface).adjust(paper) { controlsReadable(it, ink, paper) }
        val background =
            reserve(theme.background).adjust(paper) { controlsReadable(surface, ink, hover(it)) }
        val sidebar = hover(background)
        val selection =
            theme.selection?.let {
                val requested = ground(it)
                val windowLevel = background.level()
                val level = requested.level()
                val contrast =
                    (maxOf(windowLevel, level) + 0.05) / (minOf(windowLevel, level) + 0.05)
                if (contrast >= 1.15) requested
                else ground(requested.readable(ink, windowLevel, 1.15))
            } ?: ground(sidebar.readable(ink, sidebar.level(), 1.08))
        val fills =
            mapOf(
                bgWindow to background,
                bgSheet to surface,
                bgFloat to surface,
                bgWindowHover to sidebar,
                bgWindowChosen to selection,
                bgFill to fill(surface),
                bgFillStrong to strong(surface),
            )
        val limit =
            worst(
                fills.values +
                    listOf(diffAddBg, diffDelBg, diffHunkBg, statusApprBadgeBg).map { it.rgb() }
            )
        val primary =
            theme.text.readable(
                ink,
                combine(limit, worst(listOf(diffAddWord.rgb(), diffDelWord.rgb()))),
            )
        val text = primary.adjust(ink) { controlsReadable(surface, it, sidebar) }
        val link = theme.accent.readable(ink, limit)
        fun tint(amount: Double, colour: Int = link) =
            surface.mix(colour, amount).readable(paper, limit, 1.0)
        val textLimit = combine(limit, controlLimit(surface, text, sidebar))
        fun secondary(amount: Double) = text.mix(surface, amount).readable(ink, textLimit)
        val muted = secondary(0.32)
        val colors = (fills + pair).toMutableMap()
        colors[accentSoft] = tint(0.1)
        colors[userMsgBg] = tint(0.15)
        colors[barTrack] = strong(surface)
        colors[borderSubtle] = theme.border
        colors[borderStrong] = theme.border.mix(ink, 0.15).readable(paper, muted.level(), 3.0)
        colors[textPrimary] = text
        colors[textMuted] = muted
        colors[textSubtle] = secondary(0.44)
        colors[accent] = link
        colors[accentFg] = paper
        colors[accentHover] = link.mix(ink, 0.16)
        colors[accentBorder] = surface.mix(link, 0.36)
        for (token in entries) {
            val minimum =
                when {
                    foreground.matchesAt(token.cssName, 0) -> 4.5
                    chart.matchesAt(token.cssName, 0) -> 3.0
                    else -> continue
                }
            colors[token] = (theme.syntax[token] ?: token.rgb()).readable(ink, limit, minimum)
        }
        val named = entries.associateBy { it.cssName }
        for ((name, token) in named) {
            val look = softLook.matchEntire(name)?.let { named.getValue(it.groupValues[1]) }
            if (look != null) colors[token] = tint(0.15, look.rgb(dark))
        }
        colors.mapValues { it.value.color() }
    }
