package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ComposeUiTestConfig
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.v2.runAndroidComposeUiTest
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class MovingTest {
    private class Scale(value: Float) : MotionDurationScale {
        private val state = mutableFloatStateOf(value)
        override val scaleFactor
            get() = state.floatValue

        fun set(value: Float) {
            state.floatValue = value
            Snapshot.sendApplyNotifications()
        }
    }

    /** [during] gets a function that lets time pass and tells what was shown meanwhile. */
    private fun shown(scale: Scale, during: (pass: (Long) -> List<Float>) -> Unit) =
        runAndroidComposeUiTest<MainActivity>(ComposeUiTestConfig(effectContext = scale)) {
            val movement = pulse(1000, LinearEasing)
            val seen = mutableListOf<Float>()
            mainClock.autoAdvance = false
            runOnUiThread {
                checkNotNull(activity).setContent {
                    val value = rememberMovement(movement).floatValue
                    SideEffect { seen += value }
                }
            }
            mainClock.advanceTimeBy(1000)
            during { time ->
                seen.clear()
                mainClock.advanceTimeBy(time)
                seen.toList()
            }
        }

    @Test
    fun aMarkThatMovesForTenSecondsChangesOnlyForEachStep() =
        shown(Scale(1f)) { pass ->
            val seen = pass(10_000)
            assertTrue("changed ${seen.size} times", seen.size in 95..105)
            assertEquals(0.35f, seen.min(), 0.001f)
            assertEquals(1f, seen.max(), 0.001f)
            for ((a, b) in seen.zipWithNext()) assertEquals(0.065f, abs(a - b), 0.001f)
        }

    @Test
    fun aMarkStandsStillWithoutAnimations() {
        val scale = Scale(0f)
        shown(scale) { pass ->
            assertEquals(emptyList<Float>(), pass(10_000))
            scale.set(1f)
            assertTrue(pass(2100).size > 10)
            scale.set(0f)
            assertEquals(1f, pass(2000).last())
            assertEquals(emptyList<Float>(), pass(10_000))
        }
    }
}
