package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties.LiveRegion
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ProjectListTest : ProjectListFixture() {
    @Test
    fun aRowSaysWhatIsNewAndThenHowOldItIs() = runTest {
        val fake = open()
        order("shop", "garden", "letters")
        assertEquals("The new shop, 2 for you, 1 h ago", heard("shop"))
        change(fake, chat("garden", now - 2 * AN_HOUR) { put("unread", true) })
        compose.onNodeWithTag("project-unread", useUnmergedTree = true).assertExists()
        assertEquals("Garden for the street, unread, 2 h ago", heard("garden"))
        press(row("garden"))
        settle()
        systemBack()
        settle()
        assertEquals("Garden for the street, 2 h ago", heard("garden"))
        compose.onNodeWithTag("project-unread", useUnmergedTree = true).assertDoesNotExist()
        change(fake, chat("garden", now - 2 * AN_HOUR, "beds") { put("state", "working") })
        assertEquals("Garden for the street, 1 working, 2 h ago", heard("garden"))
    }

    @Test
    fun aProjectWithNewsMovesToTheTopButNotUnderTheFinger() = runTest {
        val fake = open()
        change(fake, chat("letters", now))
        order("letters", "shop", "garden")
        tag("projects").performTouchInput { down(Offset(width / 2f, height * 0.7f)) }
        settle()
        change(fake, chat("garden", now + 1))
        order("letters", "shop", "garden")
        tag("projects").performTouchInput { up() }
        settle()
        order("garden", "letters", "shop")
    }

    @Test
    fun aPressOnARowThatJustMovedThereOpensNothing() = runTest {
        val fake = open()
        compose.mainClock.autoAdvance = false
        change(fake, chat("letters", now))
        compose.mainClock.advanceTimeBy(100)
        tag("projects").performTouchInput { click(Offset(width / 2f, height * 0.25f)) }
        compose.mainClock.autoAdvance = true
        settle()
        tag("projects").assertExists()
        press(row("letters"))
        tag("projects").assertDoesNotExist()
    }

    @Test
    fun pinnedProjectsStandAboveAndTheBoxGoesWithTheFirst() = runTest {
        val fake = open()
        tag("projects-none-pinned").assertIsDisplayed()
        change(fake, chat("letters", now - 3 * AN_HOUR) { put("pinnedAt", 1) })
        tag("projects-none-pinned").assertDoesNotExist()
        order("letters", "shop", "garden")
        compose.onNodeWithText("Pinned").assertIsDisplayed()
        compose.onNodeWithText("More projects").assertIsDisplayed()
    }

    @Test
    fun theFloatingButtonLeavesTheLastRowFree() = runTest {
        open {
            three()
            repeat(20) { project("p$it", "Project $it") }
        }
        tag("project-new").assertIsEnabled()
        tag("projects").performScrollToNode(hasTestTag(row("p0")))
        tag("projects").performTouchInput { swipeUp() }
        settle()
        val last = tag(row("p0")).fetchSemanticsNode().boundsInRoot
        assertTrue(last.bottom <= top("project-new"))
        press("project-new")
        tag("project-form").assertExists()
    }

    @Test
    fun aNewProjectNeedsAComputerThatTakesOne() = runTest {
        val fake = open()
        fake.drop()
        settle()
        tag("project-new").assertIsNotEnabled()
        fake.connect()
        settle()
        tag("project-new").assertIsEnabled()
    }

    @Test
    fun withoutAProjectThePageSaysWhatOneIs() = runTest {
        val fake = open { missions() }
        compose.onNodeWithText("Give away a stream of work").assertIsDisplayed()
        tag("project-new").assertIsDisplayed().assertIsEnabled()
        fake.change(fake.missions.add("shop", "The new shop", session = "chat-shop"))
        settle()
        tag(row("shop")).assertIsDisplayed()
        compose.onNodeWithText("Give away a stream of work").assertDoesNotExist()
    }

    @Test
    fun withOnlyArchivedProjectsThePageLeadsToThem() = runTest {
        open { project("old", "The old shop", archivedAt = now - 5 * AN_HOUR) }
        compose.onNodeWithText("Give away a stream of work").assertIsDisplayed()
        tag("projects-search-open").assertDoesNotExist()
        tag("projects-filter").assertContentDescriptionEquals("Filter: All projects")
        press("projects-archived")
        tag("projects-filter").assertContentDescriptionEquals("Filter: Archived")
        assertEquals("The old shop, archived, 5 h ago", heard("old"))
    }

    @Test
    fun theFilterShowsPinnedOrArchivedProjects() = runTest {
        val fake = open { withArchived() }
        tag(row("old")).assertDoesNotExist()
        press("projects-filter")
        tag("projects-filter-ALL").assertIsSelected()
        tag("projects-filter-PINNED").assertIsNotSelected()
        press("projects-filter-PINNED")
        compose.onNodeWithText("No pinned projects.").assertIsDisplayed()
        press("projects-all")
        order("shop", "garden", "letters")
        change(fake, chat("garden", now) { put("pinnedAt", 1) })
        press("projects-filter")
        press("projects-filter-PINNED")
        tag(row("garden")).assertIsDisplayed()
        tag(row("shop")).assertDoesNotExist()
        compose.onNodeWithText("Pinned").assertDoesNotExist()
        press("projects-filter")
        press("projects-filter-ARCHIVED")
        order("old", "older")
        tag(row("garden")).assertDoesNotExist()
    }

    private fun TestScope.seek(text: String) {
        tag("projects-search").performTextClearance()
        tag("projects-search").performTextInput(text)
        settle()
    }

    @Test
    fun aSearchFindsNamesAndSaysHowManyAreArchived() = runTest {
        open { withArchived() }
        press("projects-search-open")
        tag("projects-search").assertIsFocused()
        tag("project-new").assertDoesNotExist()
        seek(" SHÓP ")
        tag(row("shop")).assertIsDisplayed()
        tag(row("garden")).assertDoesNotExist()
        tag("projects-none-pinned").assertDoesNotExist()
        compose.onNodeWithText("More projects").assertIsDisplayed()
        tag("projects-archived-matches").assertTextEquals("2 archived projects match")
        seek("castle")
        compose
            .onNodeWithText("No project has \u201ccastle\u201d in its name.")
            .assertIsDisplayed()
            .assert(SemanticsMatcher.keyIsDefined(LiveRegion))
        seek("shop")
        press("projects-archived-matches")
        order("old", "older")
        tag("projects-search").assertTextEquals("shop")
        systemBack()
        settle()
        tag("projects-search").assertDoesNotExist()
        order("old", "older")
    }

    @Test
    fun backFromAProjectLeadsToTheSearch() = runTest {
        open()
        press("projects-search-open")
        seek("garden")
        press(row("garden"))
        tag("projects").assertDoesNotExist()
        systemBack()
        settle()
        tag("projects-search").assertTextEquals("garden").assertIsNotFocused()
        tag(row("garden")).assertIsDisplayed()
        tag(row("shop")).assertDoesNotExist()
    }

    @Test
    fun filterAndSearchSurviveARecreatedActivity() = runTest {
        open { withArchived() }
        press("projects-filter")
        press("projects-filter-ARCHIVED")
        press("projects-search-open")
        seek("older")
        compose.activityRule.scenario.recreate()
        settle()
        tag("projects-search").assertTextEquals("older")
        tag(row("older")).assertIsDisplayed()
        tag(row("old")).assertDoesNotExist()
        systemBack()
        settle()
        tag("projects-filter").assertContentDescriptionEquals("Filter: Archived")
    }

    @Test
    @Config(qualifiers = "w320dp-h568dp", fontScale = 2f)
    fun everyRowCanBePressedWithLargeTextOnASmallPhone() = everyRowCanBePressed(320f)

    @Test
    @Config(qualifiers = "w844dp-h390dp-land")
    fun everyRowCanBePressedOnATurnedPhone() = everyRowCanBePressed(844f)

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun everyRowCanBePressedInAWideWindow() = everyRowCanBePressed(1000f)

    private fun everyRowCanBePressed(width: Float) = runTest {
        open()
        for (name in listOf("shop", "garden", "letters")) {
            tag("projects").performScrollToNode(hasTestTag(row(name)))
            tag("projects").performTouchInput { swipeUp(durationMillis = 400) }
            settle()
            tag("projects").performScrollToNode(hasTestTag(row(name)))
            val bounds = tag(row(name)).assertHeightIsAtLeast(56.dp).getUnclippedBoundsInRoot()
            assertTrue(bounds.left >= 0.dp && bounds.right <= width.dp)
        }
    }
}
