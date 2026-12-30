package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.folderSymbolGroups
import org.junit.Assert.*
import org.junit.Test

class ProjectIconTest {
    @Test
    fun aTileShowsTheFirstLetter() {
        assertEquals("T", tileLetter("tidepool"))
        assertEquals("H", tileLetter("  .harbor"))
        assertEquals("É", tileLetter("école"))
    }

    @Test
    fun onlyTheInitialsPickerSuggestsTwoLettersOrDigits() {
        assertEquals("R9", suggestedInitials("répertoire 9"))
        assertEquals("桜庭", suggestedInitials("桜庭"))
        assertEquals("𐐀山", suggestedInitials("𐐨-山"))
        assertEquals("", suggestedInitials(". !"))
        val draft = FolderIconDraft("Amber River", FolderIconChoice())
        assertEquals(IconPart.PICTURES, draft.part)
        assertNull(draft.selection(draft.part, listOf("logo.png")))
        assertEquals("AR", draft.initials)
        assertEquals("A", tileLetter(draft.name))
    }

    @Test
    fun theDraftOpensOnItsSavedMarkAndEditsLeaveItAlone() {
        val saved = FolderIconChoice(LETTER_ICON, FolderMark.Symbol("rocket", 8))
        val draft = FolderIconDraft("Amber River", saved)
        assertEquals(IconPart.SYMBOLS, draft.part)
        assertEquals(saved, draft.selection(draft.part, emptyList()))
        draft.symbol = "unavailable"
        assertNull(draft.selection(draft.part, emptyList()))
        draft.symbol = "folder"
        draft.color = 18
        assertNull(draft.selection(draft.part, emptyList()))
        draft.color = 3
        assertEquals(FolderMark.Symbol("folder", 3), draft.selection(draft.part, emptyList())?.mark)
        draft.part = IconPart.INITIALS
        draft.initials = "泉٣"
        val edited = assertNotNullChoice(draft)
        assertEquals(LETTER_ICON, edited.path)
        assertEquals(FolderMark.Initials("泉٣", 3), edited.mark)
        assertEquals("泉٣", FolderIconDraft(draft.name, edited).initials)
        for (invalid in listOf("", "!!!", "a.", "123", "🚀", "Ⅳ")) {
            draft.initials = invalid
            assertNull(draft.selection(draft.part, emptyList()))
        }
        assertEquals(FolderMark.Symbol("rocket", 8), draft.saved.mark)
    }

    private fun assertNotNullChoice(draft: FolderIconDraft) =
        checkNotNull(draft.selection(draft.part, emptyList()))

    @Test
    fun theEmojiFieldRequiresExactlyOneEmoji() {
        val draft = FolderIconDraft("Amber", FolderIconChoice())
        draft.part = IconPart.EMOJI
        for (emoji in listOf("🚀", "🇲🇽", "👍🏽", "👩🏾‍💻", "👨‍👩‍👧‍👦", "1️⃣")) {
            draft.emoji = emoji
            val choice = assertNotNullChoice(draft)
            assertEquals(FolderMark.Emoji(emoji), choice.mark)
            assertEquals(emoji, FolderIconDraft(draft.name, choice).emoji)
        }
        for (invalid in listOf("", "X", "!", "🌊🌊", "🇲", "🙂 ", "🚀‍", "🚀‍".repeat(9) + "🚀")) {
            draft.emoji = invalid
            assertNull(draft.selection(draft.part, emptyList()))
        }
    }

    @Test
    fun aPictureMustBeOfferedAndTheFirstOneIsAnExplicitChoice() {
        val saved = FolderIconChoice("app.png")
        val draft = FolderIconDraft("Amber", saved)
        val offered = listOf("logo.png", "public/icon.jpg")
        assertNull(draft.selection(draft.part, offered))
        assertEquals("app.png", draft.path)
        draft.path = offered.first()
        assertEquals(FolderIconChoice("logo.png"), draft.selection(draft.part, offered))
        draft.path = LETTER_ICON
        assertEquals(FolderIconChoice(LETTER_ICON), draft.selection(draft.part, emptyList()))
    }

    @Test
    fun everySymbolHasArtworkAndAName() {
        val names = folderSymbolGroups.values.flatten().map { it.name }
        assertEquals(folderPictures.keys.sorted(), names.sorted())
        assertTrue(names.all { folderPictures.getValue(it).label.isNotBlank() })
    }
}
