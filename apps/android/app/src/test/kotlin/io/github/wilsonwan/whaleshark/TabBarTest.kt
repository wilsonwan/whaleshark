package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class TabBarRoutesTest {
    @Test
    fun tabsAndPagesPushedOnThemShowTheBar() {
        for (route in
            listOf(
                "home",
                "archive/m1",
                "FORGE",
                "USAGE",
                "files",
                "page/projects",
                "page/agents",
                "page/connection",
            )) assertTrue(route, showsPlaces(route, fullScreenSessions = true))
    }

    @Test
    fun settingsAndEveryPageInItCoverTheBar() {
        assertFalse(showsPlaces("page/settings", fullScreenSessions = false))
        assertFalse(showsPlaces("settings/appearance", fullScreenSessions = false))
        assertFalse(showsPlaces("settings/connection", fullScreenSessions = false))
        assertFalse(showsPlaces("notification-setup", fullScreenSessions = false))
    }

    @Test
    fun aSessionFollowsTheSetting() {
        assertTrue(showsPlaces("session/m1/s1", fullScreenSessions = false))
        assertTrue(showsPlaces("starting", fullScreenSessions = false))
        assertFalse(showsPlaces("session/m1/s1", fullScreenSessions = true))
        assertFalse(showsPlaces("starting", fullScreenSessions = true))
    }
}

class TabBarTest : ShellFixture() {
    @Test
    @Config(qualifiers = "w400dp-h900dp-mdpi")
    fun theBarKeepsEqualWidthsWhenTheLabelsFit() = runTest {
        openList()
        val widths = Place.entries.map { tag("place-$it").fetchSemanticsNode().boundsInRoot.width }
        assertTrue(widths.max() - widths.min() <= 1f)
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp-420dpi")
    fun aNarrowBarFitsEveryLargeLabelEvenAfterReordering() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        openList()
        fun checkLabels() {
            val sizes =
                Place.entries.map { place ->
                    tag("place-$place")
                        .assertHasClickAction()
                        .assertWidthIsAtLeast(48.dp)
                        .assertHeightIsAtLeast(48.dp)
                    val results = mutableListOf<TextLayoutResult>()
                    compose
                        .onNode(
                            hasText(place.label) and hasAnyAncestor(hasTestTag("place-$place")),
                            useUnmergedTree = true,
                        )
                        .assertIsDisplayed()
                        .performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                            assertTrue(it(results))
                        }
                    val label = results.single()
                    assertEquals(420f / 160, label.layoutInput.density.density, 0f)
                    assertEquals(2f, label.layoutInput.density.fontScale, 0f)
                    assertFalse(place.label, label.didOverflowWidth)
                    assertTrue(place.label, label.getLineLeft(0) >= 0f)
                    assertTrue(place.label, label.getLineRight(0) <= label.size.width)
                    assertEquals(1, label.lineCount)
                    label.layoutInput.style.fontSize.value
                }
            assertTrue(sizes.distinct().single() >= 6f)
        }
        val bar = tag("places").fetchSemanticsNode().boundsInRoot
        fun tab(place: Place) = tag("place-$place").fetchSemanticsNode().boundsInRoot
        checkLabels()
        assertTrue(tab(Place.USAGE).right <= tab(Place.AUTOMATIONS).left)
        compose.runOnIdle { app.reading.move(Place.AUTOMATIONS, -1) }
        checkLabels()
        assertTrue(tab(Place.AUTOMATIONS).right <= tab(Place.USAGE).left)
        assertEquals(bar.height, tag("places").fetchSemanticsNode().boundsInRoot.height, 0f)
    }

    @Test
    fun aSessionSitsAboveTheBarUntilItIsFullScreen() = runTest {
        openList()
        tap("session-s1")
        testScheduler.runCurrent()
        awaitTag("conversation")
        val bar = tag("places").assertIsDisplayed().getBoundsInRoot()
        assertTrue(tag("message").getBoundsInRoot().bottom <= bar.top)
        tag("place-SESSIONS").assertIsSelected()
        compose.runOnIdle { app.phone.fullScreenSessions(true) }
        tag("places").assertDoesNotExist()
        tag("conversation").assertIsDisplayed()
    }

    @Test
    fun aTabGoesToItsRootFromAPushedPage() = runTest {
        openList()
        tap("session-s1")
        testScheduler.runCurrent()
        awaitTag("conversation")
        tap("place-FORGE")
        tag("conversation").assertDoesNotExist()
        tag("place-FORGE").assertIsSelected()
        tap("place-SESSIONS")
        tag("conversation").assertDoesNotExist()
        tag("home").assertIsDisplayed()
    }

    @Test
    fun aPagePushedOnATabKeepsTheBarAndTheTab() = runTest {
        openList()
        tap("place-FORGE")
        openSettings("projects")
        awaitTag("projects")
        tag("places").assertIsDisplayed()
        tag("place-FORGE").assertIsSelected()
        systemBack()
        tag("places").assertIsDisplayed()
        tag("place-FORGE").assertIsSelected()
    }

    @Test
    fun settingsCoverTheBarAndKeepTheChoiceOnThePhone() = runTest {
        openList()
        openSettings("appearance")
        awaitTag("appearance")
        tag("places").assertDoesNotExist()
        assertFalse(app.phone.fullScreenSessions)
        tag("full-screen-sessions").performScrollTo().assertIsOff().performClick()
        assertTrue(app.phone.fullScreenSessions)
        val prefs = app.getSharedPreferences("phone", Context.MODE_PRIVATE)
        compose.waitUntil(5000) { prefs.getBoolean("full-screen-sessions", false) }
        systemBack()
        systemBack()
        tag("places").assertIsDisplayed()
    }
}
