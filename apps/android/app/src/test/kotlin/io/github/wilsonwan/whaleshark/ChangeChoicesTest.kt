package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ChangeKind
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.theme.ChangeColours
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class ChangeChoicesTest : ShellFixture() {
    private fun show(name: String) = tag(name).performScrollTo()

    @Test
    fun bothChoicesAreKeptAndFollowAnotherDevice() {
        openSettings("appearance")
        show("change-colours-red-green").assertIsSelected()
        show("change-start-auto").assertIsSelected()
        show("change-colours-blue-orange").performClick()
        show("change-start-folded").performClick()
        compose.waitForIdle()
        assertEquals("blue-orange", app.shared[Settings.changesColours])
        assertEquals("folded", app.shared[Settings.changesStart])
        assertEquals(ChangeColours.BLUE_ORANGE, app.phone.colours.changes)
        assertEquals("folded", app.phone.changesStart)

        compose.runOnIdle {
            app.shared[Settings.changesColours] = "red-green"
            app.shared[Settings.changesStart] = "open"
        }
        show("change-colours-red-green").assertIsSelected()
        show("change-start-open").assertIsSelected()
        compose
            .onNodeWithText("Files you marked as read stay folded.", substring = true)
            .assertExists()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-mdpi", fontScale = 2f)
    fun theChoicesFitASmallPhoneWithTheLargestText() {
        openSettings("appearance")
        for (name in
            listOf(
                "change-colours-red-green",
                "change-colours-blue-orange",
                "change-start-auto",
                "change-start-open",
                "change-start-folded",
            )) {
            val node = show(name).assertIsDisplayed().assertHeightIsAtLeast(touchTarget)
            val box = node.getUnclippedBoundsInRoot()
            assertTrue(name, box.left.value >= 0 && box.right.value <= 320)
        }
    }

    @Test
    fun theSampleIsForTheEyeAlone() {
        openSettings("appearance")
        val sample = show("change-sample").fetchSemanticsNode()
        assertFalse(SemanticsProperties.Text in sample.config)
        assertFalse(SemanticsProperties.ContentDescription in sample.config)
        compose.onNodeWithText("+12").assertDoesNotExist()
    }

    @Test
    fun addedAndDeletedFilesOfTheForgeTakeTheColoursOfChanges() {
        assertEquals(ColorTokens.diffAddFg, ChangeKind.ADDED.forgeState().color)
        assertEquals(ColorTokens.diffDelFg, ChangeKind.DELETED.forgeState().color)
        assertNull(ChangeKind.MODIFIED.forgeState().color)
    }
}
