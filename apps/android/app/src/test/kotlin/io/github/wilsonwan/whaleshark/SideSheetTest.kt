package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import org.junit.Test
import org.robolectric.annotation.Config

class SideSheetTest : ShellFixture() {
    private suspend fun TestScope.open(): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1", "done"),
                    FakeMachine.session("s2", "working"),
                ),
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        awaitTag("session-s1")
        return fake
    }

    private fun swipe(on: String, right: Boolean = true) =
        tag(on).performTouchInput {
            val (from, to) = if (right) .2f to .9f else .9f to .1f
            swipe(percentOffset(from, .5f), percentOffset(to, .5f), 200)
        }

    private fun assertOpen() {
        tag("side-menu").assertIsDisplayed()
        tag("places").assertDoesNotExist()
    }

    private fun assertClosed() {
        tag("side-menu").assertDoesNotExist()
        tag("places").assertIsDisplayed()
    }

    @Test
    fun aSwipeToTheRightOpensItOnEveryTabAndBackClosesIt() = runTest {
        open()
        for (place in Place.entries) {
            tap("place-$place")
            testScheduler.runCurrent()
            assertClosed()
            compose.onNodeWithTag("places").performTouchInput {
                swipe(
                    Offset(width * .2f, -height.toFloat()),
                    Offset(width * .9f, -height.toFloat()),
                    200,
                )
            }
            assertOpen()
            systemBack()
            assertClosed()
        }
    }

    @Test
    fun itClosesWithASwipeBackAndFromOutside() = runTest {
        open()
        tap("side-sheet-open")
        assertOpen()
        swipe("side-menu", right = false)
        assertClosed()
        tap("side-sheet-open")
        tag("side-sheet").performTouchInput { click(Offset(width + 10f, height / 2f)) }
        assertClosed()
    }

    @Test
    fun aShortDragFallsBack() = runTest {
        open()
        tag("sessions").performTouchInput {
            down(centerLeft + Offset(40f, 0f))
            repeat(5) {
                moveBy(Offset(12f, 0f))
                advanceEventTime(200)
            }
            up()
        }
        assertClosed()
    }

    @Test
    fun itStaysOpenWhenTheScreenIsMadeAgainAndHasAName() = runTest {
        open()
        tap("side-sheet-open")
        compose.activityRule.scenario.recreate()
        awaitTag("side-menu")
        assertOpen()
        compose
            .onNode(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Menu"))
            .assert(SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss))
    }

    @Test
    fun aConversationHasNoSheetAndHidesTheTabsWhenFullScreen() = runTest {
        open()
        tap("session-s1")
        testScheduler.runCurrent()
        awaitTag("conversation")
        tag("places").assertIsDisplayed()
        tag("side-sheet-open").assertDoesNotExist()
        swipe("conversation")
        swipe("places")
        tag("side-menu").assertDoesNotExist()
        compose.runOnIdle { app.phone.fullScreenSessions(true) }
        tag("places").assertDoesNotExist()
        tap("back")
        assertClosed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun aWideWindowHasItOverTheRail() = runTest {
        open()
        tap("session-s1")
        testScheduler.runCurrent()
        awaitTag("conversation")
        tap("side-sheet-open")
        assertOpen()
        tag("conversation").assertDoesNotExist()
        systemBack()
        assertClosed()
        tag("conversation").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun theSessionListSwipesAwayAndReturnsFromBesideTheRail() = runTest {
        open()
        tap("session-s1")
        testScheduler.runCurrent()
        swipe("home", right = false)
        tag("home").assertDoesNotExist()
        tag("conversation").assertIsDisplayed()
        tag("toggle-session-list").assertContentDescriptionEquals("Show session list")
        swipe("conversation")
        tag("home").assertDoesNotExist()
        tag("conversation").performTouchInput {
            swipe(percentOffset(.02f, .5f), percentOffset(.6f, .5f), 240)
        }
        tag("session-s1").assertIsSelected()
        tag("session-list-grip").performTouchInput {
            swipe(center, center - Offset(120.dp.toPx(), 0f), 220)
        }
        tag("home").assertDoesNotExist()
        tap("toggle-session-list")
        tag("session-s1").assertIsSelected()
        swipe("home")
        assertOpen()
        systemBack()
        assertClosed()
        tag("session-s1").assertIsSelected()
    }

    @Test
    fun aDotTellsOfAConnectionThatIsOff() = runTest {
        val fake = open()
        val quiet = SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription)
        tag("side-sheet-open").assert(quiet)
        fake.drop()
        testScheduler.runCurrent()
        tag("side-sheet-open")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "A connection needs attention",
                )
            )
        tap("side-sheet-open")
        tag("open-m").assertDoesNotExist()
        tag("menu-connections").assert(hasText("office · Not connected"))
        tag("fix-m").assertDoesNotExist()
        assertControls()
        fake.connect()
        testScheduler.runCurrent()
        tag("menu-connections").assert(hasText("office · Connected"))
        systemBack()
        tag("side-sheet-open").assert(quiet)
    }
}
