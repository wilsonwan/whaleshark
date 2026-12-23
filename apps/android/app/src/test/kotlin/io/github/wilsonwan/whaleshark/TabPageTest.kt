package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@Config(qualifiers = "w411dp-h891dp-mdpi")
class TabPageTest : ShellFixture() {
    private var going by mutableStateOf(false)
    private var refreshes = 0
    private var search by mutableStateOf<HeaderSearch?>(null)

    private fun show(
        direction: LayoutDirection = LayoutDirection.Ltr,
        name: String = "Sessions",
    ) {
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                val frame = Frame(Place.SESSIONS, null, rememberSideSheet(), false) {}
                CompositionLocalProvider(LocalLayoutDirection provides direction) {
                    WhalesharkTheme {
                        TabPage(
                            frame,
                            listOf(HeaderAction(LineIcons.search, "Search", "search") {}),
                            title = name,
                            search = search,
                            refresh =
                                Refresh(going) {
                                    refreshes++
                                    going = true
                                },
                            bottom = {
                                Box(Modifier.fillMaxWidth().height(64.dp).testTag("bottom"))
                            },
                        ) {
                            LazyColumn(Modifier.fillMaxSize().testTag("list")) {
                                items(100, { it }) {
                                    Text(
                                        "Row $it",
                                        Modifier.fillMaxWidth().height(60.dp).testTag("row-$it"),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun bounds(tag: String): Rect =
        compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    private fun drag(by: Float) =
        compose.onNodeWithTag("list").performTouchInput { moveBy(Offset(0f, by)) }

    /** Puts a finger down past the distance at which a drag begins. */
    private fun hold(up: Boolean) =
        compose.onNodeWithTag("list").performTouchInput {
            down(center)
            moveBy(
                Offset(0f, if (up) -viewConfiguration.touchSlop else viewConfiguration.touchSlop)
            )
        }

    private fun title() = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))

    private fun titleBounds() = title().fetchSemanticsNode().boundsInRoot

    private fun places() = listOf(titleBounds(), bounds("list"), bounds("bottom"))

    private fun assertTitleInTheRow() {
        val button = bounds("side-sheet-open")
        assertEquals(button.center.y, titleBounds().center.y, 1f)
        assertTrue(bounds("list").top >= maxOf(button.bottom, titleBounds().bottom))
    }

    private fun rowTop() = compose.onNodeWithTag("row-0").fetchSemanticsNode().positionInRoot.y

    @Test
    fun theTitleAndTheSheetStayWhileTheListScrolls() {
        show()
        assertTitleInTheRow()
        assertEquals(66f, bounds("list").top, 1f)
        assertTrue(titleBounds().left > bounds("side-sheet-open").right)
        assertEquals(bounds("bottom").top, bounds("list").bottom, 1f)
        val before = places()
        hold(up = true)
        drag(-30f)
        assertEquals(before, places())
        assertEquals(36f, rowTop(), 1f)
        drag(30f)
        assertEquals(before, places())
        assertEquals(66f, rowTop(), 1f)
    }

    @Test
    fun aScreenReaderReadsTheTitleOnce() {
        show()
        title().assertTextEquals("Sessions")
        compose.onAllNodesWithText("Sessions", useUnmergedTree = true).assertCountEquals(1)
    }

    @Test
    fun theTitleIsBesideTheButtonFromTheRight() {
        show(LayoutDirection.Rtl)
        assertTitleInTheRow()
        assertTrue(titleBounds().right < bounds("side-sheet-open").left)
        assertTrue(titleBounds().left > bounds("search").right)
    }

    @Test
    fun aLongLargeTitleIsCutBeforeTheActions() {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        show(name = "Sessions of every computer that is connected")
        assertTitleInTheRow()
        assertTrue(titleBounds().left > bounds("side-sheet-open").right)
        assertTrue(titleBounds().right <= bounds("search").left)
        val layouts = mutableListOf<TextLayoutResult>()
        title().performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(layouts))
        }
        assertEquals(1, layouts.single().lineCount)
        assertTrue(layouts.single().isLineEllipsized(0))
    }

    @Test
    @Config(qualifiers = "w740dp-h360dp-mdpi")
    fun aLowWindowHasTheSameRow() {
        show()
        assertTitleInTheRow()
        assertEquals(66f, bounds("list").top, 1f)
    }

    @Test
    fun aPullOfTheWholeWayRefreshesOverAListThatStays() {
        show()
        val before = places()
        fun assertStill() {
            assertEquals(before, places())
            assertEquals(66f, rowTop(), 1f)
        }
        hold(up = false)
        drag(40f)
        compose.onNodeWithTag("refresh-ring").assertExists()
        assertStill()
        drag(24f)
        assertStill()
        assertEquals(0, refreshes)
        compose.onNodeWithTag("list").performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(1, refreshes)
        assertStill()
        compose
            .onNodeWithTag("refresh-ring")
            .assertIsDisplayed()
            .assertContentDescriptionEquals("Refreshing")
        assertTrue(bounds("refresh-ring").top > bounds("list").top)
        going = false
        compose.waitForIdle()
        assertStill()
        compose.onNodeWithTag("refresh-ring").assertDoesNotExist()
    }

    @Test
    fun aShortPullGoesBack() {
        show()
        hold(up = false)
        drag(50f)
        compose.onNodeWithTag("list").performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(0, refreshes)
        compose.onNodeWithTag("refresh-ring").assertDoesNotExist()
        hold(up = false)
        drag(80f)
        drag(-60f)
        assertEquals(66f, rowTop(), 1f)
        compose.onNodeWithTag("list").performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(0, refreshes)
    }

    @Test
    fun theSearchTakesThePlaceOfTheButtonsAndTheTitle() {
        show()
        search =
            HeaderSearch("", "Search sessions", "words", {}, chips = { Text("All") }) {
                search = null
            }
        compose.waitForIdle()
        title().assertDoesNotExist()
        compose.onNodeWithTag("side-sheet-open").assertDoesNotExist()
        compose.onNodeWithTag("search").assertDoesNotExist()
        compose.onNodeWithTag("words").assertIsDisplayed()
        assertTrue(
            compose.onNodeWithText("All").fetchSemanticsNode().boundsInRoot.bottom <=
                bounds("list").top
        )
        compose.onNodeWithTag("words-close").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("words").assertDoesNotExist()
        assertEquals(66f, bounds("list").top, 1f)
        compose.onNodeWithTag("side-sheet-open").assertIsDisplayed()
        title().assertIsDisplayed().assertTextEquals("Sessions")
    }
}
