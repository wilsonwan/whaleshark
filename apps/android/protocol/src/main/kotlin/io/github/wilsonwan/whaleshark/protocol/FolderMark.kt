package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val FOLDER_CUSTOM_ICONS = "folder-custom-icons"

data class FolderMarkColor(val name: String, val light: Long, val dark: Long)

data class FolderSymbol(val name: String, val emoji: String)

sealed interface FolderMark {
    data class Symbol(val name: String, val color: Int) : FolderMark

    data class Emoji(val value: String) : FolderMark

    data class Initials(val value: String, val color: Int) : FolderMark
}

private val symbolNames = folderSymbolGroups.values.flatten().map { it.name }.toSet()

fun validFolderEmoji(value: String) =
    value.length <= MAX_FOLDER_EMOJI_BYTES &&
        value.toByteArray().size <= MAX_FOLDER_EMOJI_BYTES &&
        folderEmojiPattern.matches(value)

fun validFolderInitials(value: String) =
    value.codePointCount(0, value.length) in 1..2 &&
        value.codePoints().allMatch(Character::isLetterOrDigit)

fun FolderMark.isValid() =
    when (this) {
        is FolderMark.Symbol -> name in symbolNames && color in folderMarkColors.indices
        is FolderMark.Emoji -> validFolderEmoji(value)
        is FolderMark.Initials -> validFolderInitials(value) && color in folderMarkColors.indices
    }

fun FolderMark.json() = buildJsonObject {
    require(isValid())
    when (this@json) {
        is FolderMark.Symbol -> {
            put("kind", "symbol")
            put("name", name)
            put("color", color)
        }
        is FolderMark.Emoji -> {
            put("kind", "emoji")
            put("value", value)
        }
        is FolderMark.Initials -> {
            put("kind", "initials")
            put("value", value)
            put("color", color)
        }
    }
}

/** A mark this version cannot draw leaves the folder's letter. */
fun readFolderMark(value: JsonElement, path: String = "folderMark"): FolderMark? {
    try {
        val fields = Fields(readObject(value, path), path)
        fun color() = fields.count("color").coerceAtMost(folderMarkColors.size.toLong()).toInt()
        val mark =
            when (fields.string("kind")) {
                "symbol" -> FolderMark.Symbol(fields.string("name"), color())
                "emoji" -> FolderMark.Emoji(fields.string("value"))
                "initials" -> FolderMark.Initials(fields.string("value"), color())
                else -> return null
            }
        return mark.takeIf { it.isValid() }
    } catch (_: JsonReadException) {
        return null
    }
}
