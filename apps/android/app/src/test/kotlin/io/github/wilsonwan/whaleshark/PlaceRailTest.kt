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
    fun largeTextLeavesTheRailTheSameWidth() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        openList()
        tag("places").assertWidthIsEqualTo(84.dp)
        assertTabs()
    }
}
