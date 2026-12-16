package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@Config(qualifiers = "w840dp-h900dp")
class PlaceRailTest : ShellFixture() {
    private fun labelKeepsItsMargins() {
        val rail = tag("places").getBoundsInRoot()
        for (place in Place.entries) {
            val label =
                compose
                    .onNode(
                        hasText(place.label) and hasAnyAncestor(hasTestTag("place-$place")),
                        useUnmergedTree = true,
                    )
                    .getBoundsInRoot()
            assertTrue(place.label, label.left - rail.left >= 8.dp)
            assertTrue(place.label, rail.right - label.right >= 8.dp)
        }
    }

    @Test
    fun everyLabelFitsInsideTheRail() = runTest {
        openList()
        labelKeepsItsMargins()
    }

    @Test
    fun everyLabelFitsInsideTheRailAtLargeText() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        openList()
        labelKeepsItsMargins()
    }
}
