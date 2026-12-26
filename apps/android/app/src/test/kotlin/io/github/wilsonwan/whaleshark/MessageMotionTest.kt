package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Insets
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import java.io.File
import java.time.Duration
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer
import org.robolectric.shadows.ShadowSystemClock

internal class TestKeyboard(field: SemanticsNodeInteraction) {
    private val view = (field.fetchSemanticsNode().root as ViewRootForTest).view.rootView
    private val ime = WindowInsets.Type.ime()
    private val animation = WindowInsetsAnimation(ime, null, 320)

    private fun insets(height: Int) =
        WindowInsets.Builder().setInsets(ime, Insets.of(0, 0, 0, height)).build()

    fun start(show: Boolean) {
        view.dispatchWindowInsetsAnimationPrepare(animation)
        view.dispatchApplyWindowInsets(insets(if (show) 240 else 0))
        view.dispatchWindowInsetsAnimationStart(
            animation,
            WindowInsetsAnimation.Bounds(Insets.NONE, Insets.of(0, 0, 0, 240)),
        )
    }

    fun move(height: Int) {
        view.dispatchWindowInsetsAnimationProgress(insets(height), listOf(animation))
    }

    fun end() {
        view.dispatchWindowInsetsAnimationEnd(animation)
    }
}

@Config(shadows = [ShadowNativeHardwareRenderer::class])
class MessageMotionTest : ShellFixture() {
    private fun save(name: String, bitmap: Bitmap) {
        val folder = File("../../../proof").apply { mkdirs() }
        folder.resolve("$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun render(theme: String) = runTest {
        openList()
        testScheduler.runCurrent()
        compose.waitForIdle()
        fun picture() = compose.onRoot().captureToImage().asAndroidBitmap()
        val before = picture()
        save("after-$theme", before)
        val height = before.height / 3
        val strip = Bitmap.createBitmap(before.width * 7, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(strip)
        val clock = compose.mainClock
        clock.autoAdvance = false
        fun frame(index: Int, millis: Long): Float {
            clock.advanceTimeBy(millis)
            compose.waitForIdle()
            val image = picture()
            canvas.drawBitmap(
                image,
                (index * image.width).toFloat(),
                (height - image.height).toFloat(),
                null,
            )
            val field = compose.onNode(hasTestTag("message") or hasTestTag("new-session"))
            val bounds = field.getUnclippedBoundsInRoot()
            val plus = tag("attach").getUnclippedBoundsInRoot()
            val model = compose.onNode(hasTestTag("model") or hasTestTag("compact-model"))
            assertEquals(plus.top, model.getUnclippedBoundsInRoot().top)
            return bounds.top.value - plus.top.value
        }
        val closed = frame(0, 16)
        tap("new-session")
        val first = frame(1, 80)
        testScheduler.runCurrent()
        val second = frame(2, 48)
        val opened = frame(3, 224)
        tag("places").assertDoesNotExist()
        assertTrue(
            "$closed $first $second $opened",
            closed > first && first > second && second > opened,
        )
        systemBack()
        val back = frame(4, 64)
        val later = frame(5, 32)
        assertTrue("$opened $back $later $closed", opened < back && back < later && later < closed)
        tap("new-session")
        val reversed = frame(6, 112)
        assertTrue("$opened $reversed $later", reversed in (opened + 1)..(later - 1))
        clock.autoAdvance = true
        save("motion-$theme", strip)
    }

    @Test fun light() = render("light")

    @Test @Config(qualifiers = "w400dp-h900dp-night") fun dark() = render("dark")

    @Test
    fun keyboardPositionsAndReversals() {
        assertEquals(0.25f, KeyboardFrame(0, 80, 320).progress(0f), 0.0001f)
        assertEquals(0.75f, KeyboardFrame(0, 240, 320).progress(0f), 0.0001f)
        assertEquals(0.75f, KeyboardFrame(240, 240, 0).progress(0.75f), 0.0001f)
        assertEquals(0.5f, KeyboardFrame(240, 160, 0).progress(0.75f), 0.0001f)
        assertEquals(0.25f, KeyboardFrame(240, 80, 0).progress(0.75f), 0.0001f)
        assertEquals(0.625f, KeyboardFrame(80, 200, 320).progress(0.25f), 0.0001f)
        assertFalse(KeyboardFrame(320, 300, 280).moving)
    }

    @Test
    fun boxTracksTheKeyboardEvenWhenItPausesAndReverses() = runTest {
        openList()
        tap("new-session")
        flush()
        keyboard(240)
        val field = tag("message")
        val ime = TestKeyboard(field)
        fun gap() = (tag("attach").getBoundsInRoot().top - field.getBoundsInRoot().top).value
        val full = gap()
        compose.mainClock.autoAdvance = false
        compose.runOnIdle { ime.start(show = false) }
        for (bottom in listOf(180, 60, 60, 120, 240)) {
            compose.runOnIdle { ime.move(bottom) }
            compose.mainClock.advanceTimeBy(64)
            assertEquals(4f + (full - 4f) * bottom / 240, gap(), 1f)
        }
        compose.runOnIdle { ime.end() }
        compose.mainClock.autoAdvance = true
    }

    @Test
    fun wrappingDuringCollapseNeverIncreasesTheHeight() = runTest {
        openList()
        tap("new-session")
        flush()
        tag("message").performTextReplacement("Please check the changes in this file")
        val field = compose.onNode(hasTestTag("message") or hasTestTag("new-session"))
        fun height() = (tag("attach").getBoundsInRoot().bottom - field.getBoundsInRoot().top).value
        val full = height()
        compose.mainClock.autoAdvance = false
        systemBack()
        val heights =
            List(16) {
                compose.mainClock.advanceTimeByFrame()
                height()
            }
        compose.mainClock.autoAdvance = true
        assertTrue(heights.toString(), heights.zipWithNext().all { (a, b) -> a >= b })
        assertTrue(heights.toString(), full - heights.last() in 20f..40f)
    }

    @Test
    fun compactModelOpensWithoutFocus() = runTest {
        openList()
        testScheduler.runCurrent()
        val button = tag("compact-model")
        button.assertWidthIsEqualTo(48.dp).assertHeightIsEqualTo(48.dp)
        val state = button.fetchSemanticsNode().config[SemanticsProperties.StateDescription]
        assertTrue(state, state.contains("Fake agent") && state.contains("default"))
        button.performClick()
        tag("all-models").assertExists()
        dismissSheet("Model")
        tag("new-session").assertIsNotFocused()
    }

    private fun keyboard(height: Int) {
        compose.runOnIdle {
            val insets =
                WindowInsets.Builder()
                    .setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, height))
                    .build()
            compose.activity.window.decorView.dispatchApplyWindowInsets(insets)
        }
        compose.waitForIdle()
    }

    @Test
    fun hidingClosesImmediatelyButRecreationKeepsTheCaret() = runTest {
        openList()
        tap("new-session")
        testScheduler.runCurrent()
        val cursor = TextRange(3)
        tag("message").performTextReplacement("the draft")
        tag("message").performTextInputSelection(cursor)
        for (size in listOf("w752dp-h835dp", "w411dp-h960dp", "w960dp-h411dp")) {
            keyboard(180)
            keyboard(0)
            compose.onNode(hasTestTag("message") or hasTestTag("new-session")).assertIsNotFocused()
            ShadowSystemClock.advanceBy(Duration.ofMillis(600))
            RuntimeEnvironment.setQualifiers(size)
            compose.activityRule.scenario.recreate()
            flush()
            tag("message").assertIsFocused().assertTextContains("the draft")
            assertEquals(
                cursor,
                tag("message").fetchSemanticsNode().config[SemanticsProperties.TextSelectionRange],
            )
        }
    }
}
