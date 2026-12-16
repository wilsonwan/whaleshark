package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.ui.test.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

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
