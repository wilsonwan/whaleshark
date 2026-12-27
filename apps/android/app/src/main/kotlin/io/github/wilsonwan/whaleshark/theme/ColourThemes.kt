package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class ColourTheme(
    val name: String,
    val dark: Boolean,
    val background: Int,
    val surface: Int,
    val text: Int,
    val accent: Int,
    val border: Int,
) {
    val colors by lazy { WhalesharkColors(dark, derive(this)) }
}

private val hex = Regex("#[a-fA-F0-9]{6}")

internal fun readTheme(value: JsonElement): ColourTheme? {
    if (value !is JsonObject || value.size != 7) return null
    fun word(key: String) = (value[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    fun colour(key: String) = word(key)?.takeIf(hex::matches)?.drop(1)?.toInt(16)
    val name = word("name")?.trim() ?: return null
    if (name.length !in 1..64 || name.any(Char::isISOControl)) return null
    val dark =
        when (word("scheme")) {
            "light" -> false
            "dark" -> true
            else -> return null
        }
    return ColourTheme(
        name,
        dark,
        colour("background") ?: return null,
        colour("surface") ?: return null,
        colour("text") ?: return null,
        colour("accent") ?: return null,
        colour("border") ?: return null,
    )
}

/** The 24 bits of red, green and blue. All of them set is white. */
internal const val RGB_BITS = (1 shl 24) - 1

internal fun ColorToken.rgb(dark: Boolean) = (if (dark) this.dark else light).toArgb() and RGB_BITS

internal data class ColourThemes(
    val light: String = "Original",
    val dark: String = "Original",
    val own: Map<String, ColourTheme> = emptyMap(),
) {
    fun choices(night: Boolean) =
        presets.filter { it.dark == night }.associateBy { it.name } +
            own.filterValues { it.dark == night }

    fun chosen(night: Boolean): ColourTheme {
        val id = if (night) dark else light
        return own[id]?.takeIf { it.dark == night }
            ?: presets.firstOrNull { it.dark == night && it.name == id }
            ?: presets.first { it.dark == night }
    }

    operator fun get(night: Boolean) = chosen(night).colors
}

internal fun Int.color() = Color(this or (0xff shl 24))
