package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** The colours of added and removed lines, as the setting names them. */
internal enum class ChangeColours(val word: String) {
    RED_GREEN("red-green"),
    BLUE_ORANGE("blue-orange"),
}

internal data class ColourTheme(
    val name: String,
    val dark: Boolean,
    val background: Int,
    val surface: Int,
    val text: Int,
    val accent: Int,
    val border: Int,
    val terminal: List<Int?> = emptyList(),
    val selection: Int? = null,
    val syntax: Map<ColorToken, Int> = emptyMap(),
    val italicComments: Boolean = false,
) {
    val colors by lazy {
        WhalesharkColors(dark, derive(this), terminal, italicComments = italicComments)
    }
    private val blueAndOrange by lazy {
        WhalesharkColors(
            dark,
            derive(this, ChangeColours.BLUE_ORANGE),
            terminal,
            colors,
            italicComments,
        )
    }

    fun colors(changes: ChangeColours) =
        when (changes) {
            ChangeColours.RED_GREEN -> colors
            ChangeColours.BLUE_ORANGE -> blueAndOrange
        }
}

private val hex = Regex("#[a-fA-F0-9]{6}")

private fun JsonElement?.hexColour() =
    (this as? JsonPrimitive)
        ?.takeIf { it.isString }
        ?.content
        ?.takeIf(hex::matches)
        ?.drop(1)
        ?.toInt(16)

private val syntaxTokens =
    with(ColorTokens) {
        mapOf(
            "keyword" to synKw,
            "function" to synFn,
            "string" to synStr,
            "type" to synType,
            "number" to synNum,
            "comment" to synComment,
        )
    }

internal fun readTheme(
    value: JsonElement,
    terminal: JsonElement? = null,
    selection: JsonElement? = null,
    syntax: JsonElement? = null,
): ColourTheme? {
    if (value !is JsonObject || value.size != 7) return null
    fun word(key: String) = (value[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    val name = word("name")?.trim() ?: return null
    if (name.length !in 1..64 || name.any(Char::isISOControl)) return null
    val dark =
        when (word("scheme")) {
            "light" -> false
            "dark" -> true
            else -> return null
        }
    val code = syntax as? JsonObject
    val italic = code?.get("italicComments") as? JsonPrimitive
    return ColourTheme(
        name,
        dark,
        value["background"].hexColour() ?: return null,
        value["surface"].hexColour() ?: return null,
        value["text"].hexColour() ?: return null,
        value["accent"].hexColour() ?: return null,
        value["border"].hexColour() ?: return null,
        (terminal as? JsonArray)?.takeIf { it.size == 16 }?.map { it.hexColour() }.orEmpty(),
        selection.hexColour(),
        syntaxTokens
            .mapNotNull { (key, token) -> code?.get(key).hexColour()?.let { token to it } }
            .toMap(),
        italic != null && !italic.isString && italic.booleanOrNull == true,
    )
}

/** The 24 bits of red, green and blue. All of them set is white. */
internal const val RGB_BITS = (1 shl 24) - 1

internal fun ColorToken.rgb(dark: Boolean) = (if (dark) this.dark else light).toArgb() and RGB_BITS

internal data class ColourThemes(
    val light: String = "Original",
    val dark: String = "Original",
    val own: Map<String, ColourTheme> = emptyMap(),
    val changes: ChangeColours = ChangeColours.RED_GREEN,
    val lightOverride: ColourTheme? = null,
    val darkOverride: ColourTheme? = null,
) {
    fun choices(night: Boolean) =
        presets.filter { it.dark == night }.associateBy { it.name } +
            own.filterValues { it.dark == night }

    fun chosen(night: Boolean): ColourTheme {
        val local = if (night) darkOverride else lightOverride
        if (local != null) return local
        val id = if (night) dark else light
        return own[id]?.takeIf { it.dark == night }
            ?: presets.firstOrNull { it.dark == night && it.name == id }
            ?: presets.first { it.dark == night }
    }

    operator fun get(night: Boolean) = chosen(night).colors(changes)
}

internal fun Int.color() = Color(this or (0xff shl 24))
