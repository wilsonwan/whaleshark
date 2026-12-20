package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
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

internal fun ShellFixture.assertIconTabs() {
    for (place in Place.entries) {
        tag("place-$place")
            .assertHasClickAction()
            .assertContentDescriptionEquals(place.label)
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab))
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.Text))
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
    }
    tag("place-SESSIONS").assertIsSelected()
    compose.onNodeWithText("Sessions").assertIsDisplayed()
}

class TabBarTest : ShellFixture() {
    @Test
    @Config(qualifiers = "w400dp-h900dp-mdpi")
    fun theBarHasEqualWidthIconTabs() = runTest {
        openList()
        assertIconTabs()
        val widths = Place.entries.map { tag("place-$it").fetchSemanticsNode().boundsInRoot.width }
        assertTrue(widths.max() - widths.min() <= 1f)
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp-420dpi")
    fun aNarrowBarKeepsItsAccessibleNamesWhenReorderedAtLargeText() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        openList()
        val bar = tag("places").fetchSemanticsNode().boundsInRoot
        fun tab(place: Place) = tag("place-$place").fetchSemanticsNode().boundsInRoot
        assertIconTabs()
        assertTrue(tab(Place.USAGE).right <= tab(Place.AUTOMATIONS).left)
        compose.runOnIdle { app.reading.move(Place.AUTOMATIONS, -1) }
        assertIconTabs()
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
