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
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlin.math.hypot
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@Config(qualifiers = "w411dp-h891dp-mdpi")
class TopPageTest : ShellFixture() {
    private var going by mutableStateOf(false)
    private var refreshes = 0
    private lateinit var title: TitleState
    private var search by mutableStateOf<HeaderSearch?>(null)

    private fun show(direction: LayoutDirection = LayoutDirection.Ltr) {
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                title = rememberTitleState()
                val frame = Frame(Place.SESSIONS, null, rememberSideSheet(), false) {}
                CompositionLocalProvider(LocalLayoutDirection provides direction) {
                    WhalesharkTheme {
                        TabPage(
                            frame,
                            listOf(HeaderAction(LineIcons.search, "Search", "search") {}),
                            search = search,
                            state = title,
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

    @Test
    fun theTitleFollowsTheFingerAndEndsBesideTheButton() {
        show()
        assertEquals(122f, bounds("list").top, 1f)
        hold(up = true)
        drag(-14f)
        assertEquals(0.25f, title.fraction, 0.02f)
        assertEquals(108f, bounds("list").top, 1f)
        assertEquals(bounds("list").top, bounds("row-0").top, 1f)
        drag(-42f)
        assertEquals(1f, title.fraction, 0f)
        assertEquals(66f, bounds("list").top, 1f)
        assertEquals(bounds("list").top, bounds("row-0").top, 1f)
        val name = bounds("page-title")
        val button = bounds("side-sheet-open")
        assertTrue(name.left > button.right)
        assertEquals(button.center.y, name.center.y, 1f)
        drag(-30f)
        assertEquals(66f, bounds("list").top, 1f)
        assertEquals(36f, compose.onNodeWithTag("row-0").fetchSemanticsNode().positionInRoot.y, 1f)
        drag(30f + 56f)
        assertEquals(0f, title.fraction, 0f)
        assertEquals(122f, bounds("row-0").top, 1f)
    }

    @Test
    fun lettingGoOnTheWayGoesToTheNearerEnd() {
        show()
        for ((way, end) in listOf(20f to 122f, 40f to 66f)) {
            hold(up = true)
            drag(-way)
            compose.onNodeWithTag("list").performTouchInput {
                advanceEventTime(400)
                up()
            }
            compose.waitForIdle()
            assertEquals(end, bounds("list").top, 1f)
        }
        assertTrue(title.collapsed)
    }

    private fun crossesNoButton() {
        val button = bounds("side-sheet-open")
        hold(up = true)
        repeat(40) {
            drag(-4f)
            val name = bounds("page-title")
            val center = button.center
            val x = center.x.coerceIn(name.left, name.right)
            val y = center.y.coerceIn(name.top, name.bottom)
            val room = hypot(x - center.x, y - center.y)
            assertTrue("$room at ${title.fraction}: $name", room >= 22f)
        }
        assertEquals(1f, title.fraction, 0f)
    }

    @Test
    fun theTitlePassesBesideTheButton() {
        show()
        crossesNoButton()
    }

    @Test
    fun theTitlePassesBesideTheButtonFromTheRight() {
        show(LayoutDirection.Rtl)
        assertTrue(bounds("side-sheet-open").left > 300f)
        assertEquals(395f, bounds("page-title").right, 1f)
        crossesNoButton()
        assertTrue(bounds("page-title").right < bounds("side-sheet-open").left)
    }

    @Test
    fun aLargeTitlePassesBesideTheButtonToo() {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        show()
        crossesNoButton()
        assertTrue(bounds("page-title").right <= bounds("search").left)
    }

    @Test
    @Config(qualifiers = "w740dp-h360dp-mdpi")
    fun aLowWindowKeepsTheTitleBesideTheButton() {
        show()
        assertEquals(66f, bounds("list").top, 1f)
        assertTrue(bounds("page-title").left > bounds("side-sheet-open").right)
    }

    @Test
    fun aPullOfTheWholeWayRefreshesAndRestsUntilItEnds() {
        show()
        hold(up = false)
        drag(40f)
        compose.onNodeWithTag("refresh-ring").assertExists()
        assertEquals(162f, bounds("row-0").top, 1f)
        drag(24f)
        assertEquals(186f, bounds("row-0").top, 1f)
        assertEquals(0, refreshes)
        compose.onNodeWithTag("list").performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(1, refreshes)
        assertEquals(122f + 58f, bounds("row-0").top, 1f)
        compose.onNodeWithTag("refresh-ring").assertContentDescriptionEquals("Refreshing")
        going = false
        compose.waitForIdle()
        assertEquals(122f, bounds("row-0").top, 1f)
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
        assertEquals(122f, bounds("row-0").top, 1f)
        hold(up = false)
        drag(80f)
        drag(-60f)
        assertEquals(0f, title.fraction, 0f)
        compose.onNodeWithTag("list").performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(0, refreshes)
    }

    @Test
    fun theBottomStaysInItsPlaceWhileTheTitleMoves() {
        show()
        val before = bounds("bottom")
        assertEquals(before.top, bounds("list").bottom, 1f)
        hold(up = true)
        drag(-30f)
        assertEquals(before, bounds("bottom"))
        assertEquals(before.top, bounds("list").bottom, 1f)
    }

    @Test
    fun theSearchTakesThePlaceOfTheButtonsAndTheTitle() {
        show()
        search =
            HeaderSearch("", "Search sessions", "words", {}, chips = { Text("All") }) {
                search = null
            }
        compose.waitForIdle()
        compose.onNodeWithTag("page-title").assertDoesNotExist()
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
        assertEquals(122f, bounds("list").top, 1f)
        compose.onNodeWithTag("side-sheet-open").assertIsDisplayed()
        compose
            .onNodeWithText("Sessions")
            .assertIsDisplayed()
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
    }
}
