package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions.CustomActions
import androidx.compose.ui.semantics.SemanticsProperties.StateDescription
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ProjectSelectionTest : ProjectListFixture() {
    private fun FakeMachine.pins() =
        params("sessions.pin").map { it["session"].toString().trim('"') to it["pinned"].toString() }

    private fun choices(name: String) =
        tag(row(name)).fetchSemanticsNode().config[CustomActions].map { it.label }

    @Test
    fun holdingRowsSelectsThemUntilTheLastIsTakenOut() = runTest {
        open()
        hold("shop")
        compose.onNodeWithText("1 selected").assertIsDisplayed()
        tag("project-new").assertDoesNotExist()
        tag("projects-filter").assertDoesNotExist()
        tag(row("shop")).assertIsSelected()
        tag(row("garden")).assertIsNotSelected()
        press(row("garden"))
        compose.onNodeWithText("2 selected").assertIsDisplayed()
        tag(row("garden")).assertIsSelected()
        press(row("shop"))
        press(row("garden"))
        compose.onNodeWithText("Projects").assertIsDisplayed()
        tag("project-new").assertIsDisplayed()
        hold("shop")
        systemBack()
        settle()
        tag("projects").assertExists()
        tag("selection-end").assertDoesNotExist()
        hold("shop")
        press("selection-end")
        tag("projects-filter").assertIsDisplayed()
    }

    @Test
    fun theSelectionSurvivesARecreatedActivityAndKeepsTheSearch() = runTest {
        open()
        press("projects-search-open")
        tag("projects-search").performTextInput("the")
        settle()
        hold("shop")
        press(row("garden"))
        compose.activityRule.scenario.recreate()
        settle()
        compose.onNodeWithText("2 selected").assertIsDisplayed()
        press("selection-end")
        tag("projects-search").assertTextEquals("the").assertIsNotFocused()
        tag(row("shop")).assertIsDisplayed()
    }

    @Test
    fun rowsStayWhereTheyAreWhileOneIsSelected() = runTest {
        val fake = open()
        hold("shop")
        change(fake, chat("letters", now) { put("pinnedAt", 1) })
        order("shop", "garden", "letters")
        assertTrue("just now" in heard("letters"))
        press("selection-end")
        order("letters", "shop", "garden")
    }

    @Test
    fun pinningActsOnTheChatOfEachProjectAndNamesTheOneThatFailed() = runTest {
        val fake = open()
        hold("shop")
        press(row("garden"))
        fake.failNext("sessions.pin", "internal", "The disk is full.")
        press("menu-2 selected")
        tag("selected-RENAME").assertDoesNotExist()
        press("selected-PIN")
        assertEquals(listOf("chat-shop" to "true", "chat-garden" to "true"), fake.pins())
        tag("selection-end").assertDoesNotExist()
        order("garden", "shop", "letters")
        compose
            .onNodeWithText("Could not pin \u201cThe new shop\u201d. The disk is full.")
            .assertIsDisplayed()
        press("dismiss-project-problem")
        compose.onNodeWithText("Could not pin", substring = true).assertDoesNotExist()
        hold("garden")
        press("menu-1 selected")
        press("selected-UNPIN")
        assertEquals("chat-garden" to "false", fake.pins().last())
    }

    @Test
    fun aSelectionIsMarkedAsReadAndUnread() = runTest {
        val fake = open()
        hold("shop")
        press("menu-1 selected")
        press("selected-UNREAD")
        assertTrue("unread" in heard("shop"))
        hold("shop")
        press(row("garden"))
        press("menu-2 selected")
        tag("selected-UNREAD").assertDoesNotExist()
        press("selected-READ")
        assertFalse("unread" in heard("shop"))
        assertEquals(1, fake.params("sessions.markUnread").size)
    }

    @Test
    fun aProjectArchivedElsewhereLeavesTheSelection() = runTest {
        val fake = open()
        hold("shop")
        press(row("garden"))
        change(
            fake,
            fake.missions.add(
                "garden",
                "Garden for the street",
                session = "chat-garden",
                archivedAt = now,
            ),
        )
        compose.onNodeWithText("1 selected").assertIsDisplayed()
        tag(row("garden")).assertDoesNotExist()
        order("shop", "letters")
    }

    @Test
    fun aLostConnectionTurnsTheActionsOff() = runTest {
        val fake = open()
        hold("shop")
        fake.drop()
        settle()
        tag("selected-ARCHIVE").assertIsNotEnabled()
        press("menu-1 selected")
        tag("selected-PIN").assertIsNotEnabled()
        systemBack()
        settle()
        tag("selection-end").assertDoesNotExist()
        hold("garden")
        tag("selection-end").assertDoesNotExist()
        fake.connect()
        settle()
        hold("garden")
        tag("selected-ARCHIVE").assertIsEnabled()
    }

    @Test
    fun withoutTheChatThereIsNoPinAndNoMark() = runTest {
        open { project("shop", "The new shop", chat = null) }
        assertEquals(listOf("Rename", "Archive", "Select"), choices("shop"))
        hold("shop")
        press("menu-1 selected")
        tag("selected-PIN").assertIsNotEnabled()
        tag("selected-UNREAD").assertIsNotEnabled()
    }

    @Test
    fun oneArchivedProjectCanStillBeReadInItsSettings() = runTest {
        open { withArchived() }
        press("projects-filter")
        press("projects-filter-ARCHIVED")
        hold("old")
        press("menu-1 selected")
        press("project-settings")
        tag("settings-archived").assertExists()
        tag("settings-name").assertIsNotEnabled()
        press("settings-close")
        tag(row("old")).assertIsSelected()
    }

    @Test
    fun archivedProjectsAreBroughtBackAtOnce() = runTest {
        val fake = open { withArchived() }
        press("projects-filter")
        press("projects-filter-ARCHIVED")
        assertEquals(listOf("Bring back", "Select"), choices("old"))
        hold("old")
        press(row("older"))
        tag("menu-2 selected").assertDoesNotExist()
        press("selected-BRING_BACK")
        assertEquals(2, fake.params("missions.archive").count { "${it["archived"]}" == "false" })
        compose.onNodeWithText("No archived projects.").assertIsDisplayed()
        press("projects-all")
        tag(row("old")).assertExists()
    }

    @Test
    fun aSwipePinsAndTheOtherWayOnlyOpensItsButtons() = runTest {
        val fake = open()
        swipe("letters", 0.5f)
        assertEquals(listOf("chat-letters" to "true"), fake.pins())
        order("letters", "shop", "garden")
        swipe("shop", -0.9f)
        assertTrue(fake.params("missions.archive").isEmpty())
        tag("swipe-RENAME").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        tag("swipe-ARCHIVE").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        change(fake, chat("garden", now))
        order("letters", "shop", "garden")
        press("swipe-ARCHIVE")
        press("confirm")
        assertEquals(1, fake.params("missions.archive").size)
        tag(row("shop")).assertDoesNotExist()
        hold("garden")
        swipe("garden", 0.5f)
        assertEquals(1, fake.pins().size)
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theOpenProjectStaysBesideTheSelection() = runTest {
        open()
        press(row("shop"))
        hold("garden")
        compose.onNodeWithText("1 selected").assertIsDisplayed()
        tag("project-overview").assertIsDisplayed()
        tag(row("shop")).assertIsNotSelected()
        press("selection-end")
        tag(row("shop")).assertIsSelected()
        press(row("garden"))
        tag(row("garden")).assertIsSelected()
    }

    @Test
    fun aSwipedRowThatLeftTheListHoldsNothing() = runTest {
        val fake = open()
        swipe("shop", -0.4f)
        press("projects-filter")
        press("projects-filter-ARCHIVED")
        press("projects-filter")
        press("projects-filter-ALL")
        change(fake, chat("letters", now))
        order("letters", "shop", "garden")
        change(fake, fake.missions.add("bakery", "The bakery"))
        tag(row("bakery")).assertExists()
        press(row("shop"))
        tag("project-overview").assertIsDisplayed()
        systemBack()
        settle()
        swipe("garden", -0.4f)
        press("projects-search-open")
        tag("projects-search").performTextInput("shop")
        settle()
        systemBack()
        settle()
        change(fake, chat("garden", now + 1))
        order("garden", "letters", "shop")
        swipe("garden", -0.4f)
        change(
            fake,
            fake.missions.add(
                "garden",
                "Garden for the street",
                session = "chat-garden",
                archivedAt = now,
            ),
        )
        tag(row("garden")).assertDoesNotExist()
        change(fake, chat("shop", now + 2))
        order("shop", "letters")
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun backAfterARecreatedActivityLeavesTheOpenProjectBesideTheList() = runTest {
        open()
        press(row("shop"))
        hold("garden")
        compose.activityRule.scenario.recreate()
        settle()
        compose.onNodeWithText("1 selected").assertIsDisplayed()
        systemBack()
        settle()
        tag("selection-end").assertDoesNotExist()
        tag("project-overview").assertIsDisplayed()
        press("projects-search-open")
        compose.activityRule.scenario.recreate()
        settle()
        tag("projects-search").assertIsDisplayed()
        systemBack()
        settle()
        tag("projects-search").assertDoesNotExist()
        tag("project-overview").assertIsDisplayed()
        systemBack()
        settle()
        tag("project-overview").assertDoesNotExist()
    }

    @Test
    fun aScreenReaderHearsTheChoicesAndWhatIsSelected() = runTest {
        open()
        assertEquals(listOf("Pin", "Rename", "Archive", "Select"), choices("shop"))
        hold("shop")
        assertEquals(
            listOf("Selected", "Not selected"),
            listOf("shop", "garden").map {
                tag(row(it)).fetchSemanticsNode().config[StateDescription]
            },
        )
    }
}
