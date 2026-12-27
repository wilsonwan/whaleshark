package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.ui.graphics.Color
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlin.math.roundToInt

internal const val VISUAL_STYLE_ID = "whaleshark-theme"

internal class VisualColour(val light: Color, val dark: Color)

/** The colours a page can use, by their names in `packages/protocol/src/visual-style.ts`. */
internal fun visualColours(context: Context): Map<String, VisualColour> {
    val themes = context.colourThemes()
    val day = themes[false]
    val night = themes[true]
    fun look(token: ColorToken, light: Int, dark: Int) =
        VisualColour(
            if (day.original) Color(context.getColor(light)) else day[token],
            if (night.original) Color(context.getColor(dark)) else night[token],
        )
    fun token(token: ColorToken) = VisualColour(day[token], night[token])
    return mapOf(
        "--bg" to look(ColorTokens.bgSheet, R.color.look_sheet_light, R.color.look_sheet_dark),
        "--surface" to look(ColorTokens.bgFill, R.color.look_group_light, R.color.look_group_dark),
        "--text" to token(ColorTokens.textPrimary),
        "--muted" to token(ColorTokens.textMuted),
        "--line" to token(ColorTokens.borderSubtle),
        "--accent" to token(ColorTokens.accent),
        "--on-accent" to token(ColorTokens.accentFg),
        "--accent-soft" to token(ColorTokens.accentSoft),
        "--good" to token(ColorTokens.statusDone),
        "--warning" to token(ColorTokens.highlightIcon),
        "--bad" to token(ColorTokens.statusError),
        "--chart-1" to token(ColorTokens.chart1),
        "--chart-2" to token(ColorTokens.chart2),
        "--chart-3" to token(ColorTokens.chart3),
        "--chart-4" to token(ColorTokens.chart4),
        "--chart-5" to token(ColorTokens.chart5),
        "--chart-6" to token(ColorTokens.chart6),
    )
}

/** Browsers make text smaller where `monospace` is the only font. */
private const val MONO = "ui-monospace, monospace"

internal val visualRest =
    mapOf("--font" to "system-ui, sans-serif", "--mono" to MONO, "--radius" to "14px")

/** What the agent writes has this size, in sp, and a page the same in CSS pixels. */
internal const val VISUAL_TEXT_SIZE = 16.5f

/**
 * WebView lays out a page that is as high as its content in a window of no height, and does not
 * draw a gradient or a picture behind the root there. So the root's own child draws it.
 */
private const val ROOT_BACKGROUND =
    "@media(height:0){:root{contain:style;position:relative}" +
        ":root::before{content:'';position:absolute;inset:0;z-index:-1;background:inherit}" +
        "body{display:flow-root}}"

private fun Color.css() =
    listOf(red, green, blue, alpha).joinToString("", "#") { "%02x".format((it * 255).roundToInt()) }

/**
 * What a page gets before its own content. The style sits in a cascade layer, so any rule of the
 * page wins over it. It holds the colours of both themes, so a page follows the phone by itself.
 */
internal fun visualStart(context: Context): String {
    return "<!doctype html><style id=\"$VISUAL_STYLE_ID\">" + visualCss(context) + "</style>"
}

internal fun visualCss(context: Context): String {
    val colours = visualColours(context)
    fun variables(pick: (VisualColour) -> Color) =
        colours.entries.joinToString(";") { (name, colour) -> "$name:${pick(colour).css()}" }
    val rest = visualRest.entries.joinToString(";") { (name, value) -> "$name:$value" }
    return "@layer whaleshark{" +
        ":root{color-scheme:light dark;${variables { it.light }};$rest;accent-color:var(--accent);" +
        "background:transparent;color:var(--text);font-family:var(--font);" +
        "font-size:${VISUAL_TEXT_SIZE}px;line-height:1.5}" +
        "@media(prefers-color-scheme:dark){:root{${variables { it.dark }}}}" +
        "body{margin:0}a{color:var(--accent)}code,kbd,pre,samp{font-family:var(--mono)}" +
        "button,input,select,textarea{font:inherit}$ROOT_BACKGROUND}"
}
