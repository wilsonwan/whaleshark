package io.github.wilsonwan.whaleshark

import android.os.Looper
import android.provider.Settings
import android.view.Choreographer
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.platform.AndroidUiFrameClock
import androidx.compose.ui.platform.createLifecycleAwareWindowRecomposer
import androidx.compose.ui.test.ComposeUiTestConfig
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.v2.runAndroidComposeUiTest
import java.time.Duration
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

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

    /**
     * Compose's own dispatcher lives as long as the process. When an earlier test ended while it
     * waited for a frame, Robolectric dropped that frame and the dispatcher never asks for another.
     */
    @OptIn(ExperimentalComposeUiApi::class)
    private fun ComponentActivity.ownRecomposer() =
        window.decorView.createLifecycleAwareWindowRecomposer(
            Dispatchers.Main + AndroidUiFrameClock(Choreographer.getInstance()),
            lifecycle,
        )

    @Test
    @LooperMode(LooperMode.Mode.PAUSED)
    fun aMarkMayBeTheFirstToReadTheScaleOfTheSystem() {
        val movement = Movement(period = 1000, still = 1f) { 0.5f }
        var shown = 0f
        fun animations(scale: Float) {
            val resolver = RuntimeEnvironment.getApplication().contentResolver
            val name = Settings.Global.ANIMATOR_DURATION_SCALE
            Settings.Global.putFloat(resolver, name, scale)
            resolver.notifyChange(Settings.Global.getUriFor(name), null)
        }
        fun pass() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
        animations(0f)
        Robolectric.buildActivity(ComponentActivity::class.java).use { owner ->
            val activity = owner.setup().get()
            activity.setContent(activity.ownRecomposer()) {
                val value = rememberMovement(movement).floatValue
                SideEffect { shown = value }
            }
            for ((scale, expected) in listOf(0f to 1f, 1f to 0.5f, 0f to 1f)) {
                animations(scale)
                pass()
                assertEquals(expected, shown)
            }
        }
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
