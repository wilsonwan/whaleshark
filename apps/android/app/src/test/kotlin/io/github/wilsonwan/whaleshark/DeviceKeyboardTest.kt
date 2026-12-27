package io.github.wilsonwan.whaleshark

import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import androidx.test.core.app.ApplicationProvider
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowToast

@RunWith(RobolectricTestRunner::class)
class DeviceKeyboardTest {
    private val sent = mutableListOf<String>()
    private val typing = DeviceTyping {
        sent +=
            if (it[0].toInt() == 6) it.decodeToString(1)
            else "<${DeviceKey.entries[it[1].toInt()]}>"
    }
    private val field =
        DeviceField(View(ApplicationProvider.getApplicationContext()), typing).also {
            typing.field = it
        }

    private fun taken() = sent.toList().also { sent.clear() }

    private fun press(code: Int, state: Int = 0) =
        typing.press(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, code, 0, state))

    @Test
    fun aWordIsSentOnceItIsCertain() {
        field.setComposingText("n", 1)
        field.setComposingText("ni", 1)
        assertEquals(emptyList<String>(), taken())
        field.commitText("你", 1)
        field.finishComposingText()
        assertEquals(listOf("你"), taken())
        field.setComposingText("hao", 1)
        field.finishComposingText()
        assertEquals(listOf("hao"), taken())
    }

    @Test
    fun aSuggestionReplacesOnlyWhatDiffers() {
        field.commitText("w", 1)
        field.commitText("id", 1)
        taken()
        assertEquals("wid", field.getTextBeforeCursor(10, 0).toString())
        field.setComposingRegion(2, 3)
        assertEquals(emptyList<String>(), taken())
        field.commitText("fe ", 1)
        assertEquals(listOf("<BACKSPACE>", "fe "), taken())
        field.setComposingRegion(0, 5)
        field.finishComposingText()
        assertEquals(emptyList<String>(), taken())
    }

    @Test
    fun aMovedCursorMovesOnTheDevice() {
        field.commitText("cats", 1)
        taken()
        field.setSelection(1, 1)
        assertEquals(listOf("<LEFT>", "<LEFT>", "<LEFT>"), taken())
        field.commitText("o", 1)
        assertEquals(listOf("o"), taken())
        field.setSelection(5, 5)
        assertEquals(listOf("<RIGHT>", "<RIGHT>", "<RIGHT>"), taken())
    }

    @Test
    fun anEmojiGoesWithOnePress() {
        field.commitText("a👩‍💻", 1)
        taken()
        field.deleteSurroundingText(5, 0)
        assertEquals(listOf("<BACKSPACE>"), taken())
    }

    @Test
    fun deletingGoesOnWhereTheKeyboardKnowsNoText() {
        field.commitText("a", 1)
        assertTrue(press(KeyEvent.KEYCODE_DEL))
        assertTrue(press(KeyEvent.KEYCODE_DEL))
        field.deleteSurroundingText(1, 0)
        assertEquals(listOf("a", "<BACKSPACE>", "<BACKSPACE>", "<BACKSPACE>"), taken())
    }

    @Test
    fun desktopEnterCommitIsAKeyWithOrWithoutPasteSupport() {
        for (supported in listOf(false, true)) {
            val frames = mutableListOf<ByteArray>()
            val desktop =
                DeviceTyping(
                    HeldKeys(),
                    paste = if (supported) { _, _ -> error("Unexpected paste") } else null,
                ) {
                    frames += it
                }
            val input = DeviceField(View(ApplicationProvider.getApplicationContext()), desktop)
            input.commitText("\n", 1)
            assertTrue(frames.single().contentEquals(DeviceInputs.key(DeviceKey.ENTER)))
            frames.clear()
            input.beginBatchEdit()
            input.commitText("word", 1)
            input.commitText("\n", 1)
            input.endBatchEdit()
            assertEquals(2, frames.size)
            assertTrue(frames.first().contentEquals(DeviceInputs.text("word").single()))
            assertTrue(frames.last().contentEquals(DeviceInputs.key(DeviceKey.ENTER)))
        }
    }

    @Test
    fun desktopPasteUsesOneRequestAndReportsFailureWithoutRecordingText() {
        val text = "a".repeat(16 * 1024) + "\tb\nc"
        val pastes = mutableListOf<String>()
        var reject: ((String) -> Unit)? = null
        val desktop =
            DeviceTyping(
                HeldKeys(),
                paste = { value, failed ->
                    pastes += value
                    reject = failed
                },
            ) {
                sent += it.decodeToString(1)
            }
        val input = DeviceField(View(ApplicationProvider.getApplicationContext()), desktop)
        input.commitText(text, 1)
        assertEquals(listOf(text), pastes)
        assertTrue(taken().isEmpty())
        checkNotNull(reject)("Could not paste on the desktop.")
        assertEquals("Could not paste on the desktop.", ShadowToast.getTextOfLatestToast())
        input.commitText("x", 1)
        assertEquals(listOf("x"), taken())
        assertEquals("x", input.getTextBeforeCursor(10, 0).toString())
    }

    @Test
    fun desktopTextWithLineBreaksStaysLocalOnAnOlderServer() {
        val desktop = DeviceTyping(HeldKeys()) { sent += it.decodeToString() }
        val input = DeviceField(View(ApplicationProvider.getApplicationContext()), desktop)
        input.commitText("one\ntwo", 1)
        assertTrue(taken().isEmpty())
        assertEquals("", input.getTextBeforeCursor(10, 0).toString())
    }

    @Test
    fun linesBecomeEnter() {
        field.commitText("one\ntwo", 1)
        field.performEditorAction(EditorInfo.IME_ACTION_DONE)
        assertEquals(listOf("one", "<ENTER>", "two", "<ENTER>"), taken())
        assertEquals("", field.getTextBeforeCursor(10, 0).toString())
    }

    @Test
    fun whatIsComposedIsSentBeforeATouch() {
        field.setComposingText("hel", 1)
        typing.act(DeviceInputs.key(DeviceKey.HOME))
        assertEquals(listOf("hel", "<HOME>"), taken())
        assertEquals("", field.getTextBeforeCursor(10, 0).toString())
    }

    @Test
    fun aRealKeyboardWritesTooAndShortcutsStayWithTheApp() {
        assertTrue(press(KeyEvent.KEYCODE_A))
        assertTrue(press(KeyEvent.KEYCODE_A, KeyEvent.META_SHIFT_ON))
        assertTrue(press(KeyEvent.KEYCODE_SPACE))
        assertTrue(press(KeyEvent.KEYCODE_ESCAPE))
        assertTrue(typing.press(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_A)))
        assertFalse(press(KeyEvent.KEYCODE_TAB))
        assertFalse(press(KeyEvent.KEYCODE_BACK))
        assertFalse(press(KeyEvent.KEYCODE_A, KeyEvent.META_CTRL_ON))
        assertEquals(listOf("a", "A", " ", "<BACK>"), sent)
    }
}
