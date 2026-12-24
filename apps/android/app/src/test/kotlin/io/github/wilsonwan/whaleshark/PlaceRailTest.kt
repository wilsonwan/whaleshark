package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@Config(qualifiers = "w840dp-h900dp")
class PlaceRailTest : ShellFixture() {
    @Test
    fun railTabsKeepTheirNamesAndSelection() = runTest {
        openList()
        tag("places").assertWidthIsEqualTo(84.dp)
        assertTabs()
        tap("place-FORGE")
        tag("place-FORGE").assertIsSelected()
        tag("place-SESSIONS").assertIsNotSelected()
    }

    @Test
    fun settingsBelongToNoTab() = runTest {
        openList()
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings").assertExists()
        for (place in Place.entries) tag("place-$place").assertIsNotSelected()
        tap("place-SESSIONS")
        tag("settings").assertDoesNotExist()
        tag("place-SESSIONS").assertIsSelected()
    }

    @Test
    fun largeTextLeavesTheRailTheSameWidth() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        openList()
        tag("places").assertWidthIsEqualTo(84.dp)
        assertTabs()
    }
}
