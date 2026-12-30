package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.isValid

internal enum class IconPart(val label: String, val tag: String) {
    SYMBOLS("Symbols", "icon-symbols"),
    EMOJI("Emoji", "icon-emoji"),
    INITIALS("Initials", "icon-initials"),
    PICTURES("Pictures", "icon-pictures"),
}

private val initialWords = Regex("""[\p{L}\p{Nd}]+""")

internal fun suggestedInitials(name: String): String {
    val words = initialWords.findAll(name).take(2).map { it.value }.toList()
    val letters =
        if (words.size == 2) words.joinToString("") { it.prefixPoints(1) }
        else words.firstOrNull().orEmpty()
    return letters.uppercase().prefixPoints(2)
}

internal class FolderIconDraft(val name: String, val saved: FolderIconChoice) {
    private val original = saved.mark
    var part by
        mutableStateOf(
            when (original) {
                is FolderMark.Symbol -> IconPart.SYMBOLS
                is FolderMark.Emoji -> IconPart.EMOJI
                is FolderMark.Initials -> IconPart.INITIALS
                null -> IconPart.PICTURES
            }
        )
    var symbol by mutableStateOf((original as? FolderMark.Symbol)?.name ?: "folder")
    var color by
        mutableIntStateOf(
            when (original) {
                is FolderMark.Symbol -> original.color
                is FolderMark.Initials -> original.color
                else -> 0
            }
        )
    var emoji by mutableStateOf((original as? FolderMark.Emoji)?.value.orEmpty())
    var initials by
        mutableStateOf((original as? FolderMark.Initials)?.value ?: suggestedInitials(name))
    var path by mutableStateOf(saved.path.takeIf { original == null })
    var failure by mutableStateOf<String?>(null)

    fun selection(active: IconPart, offered: Collection<String>): FolderIconChoice? {
        val mark =
            when (active) {
                IconPart.SYMBOLS -> FolderMark.Symbol(symbol, color)
                IconPart.EMOJI -> FolderMark.Emoji(emoji)
                IconPart.INITIALS -> FolderMark.Initials(initials, color)
                IconPart.PICTURES -> {
                    val chosen = path ?: return null
                    if (chosen != LETTER_ICON && chosen !in offered) return null
                    return FolderIconChoice(chosen)
                }
            }
        if (!mark.isValid() || (mark is FolderMark.Symbol && mark.name !in folderPictures))
            return null
        return FolderIconChoice(LETTER_ICON, mark)
    }
}
