package io.github.wilsonwan.whaleshark

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TerminalDrawingTest {
    private val actions = mutableListOf<String>()
    private val shift = KeyEvent.META_SHIFT_ON
    private val ctrl = KeyEvent.META_CTRL_ON

    private fun press(
        code: Int,
        modifiers: Int,
        action: Int = KeyEvent.ACTION_DOWN,
        repeat: Int = 0,
    ) =
        terminalShortcut(
            KeyEvent(0, 0, action, code, repeat, modifiers),
            paste = { actions += "paste" },
            copy = { actions += "copy" },
        )

    @Test
    fun copyAndPasteHappenOncePerPressEvenWhenAKeyRepeats() {
        for ((key, modifiers) in
            listOf(
                KeyEvent.KEYCODE_C to (ctrl or shift),
                KeyEvent.KEYCODE_V to (ctrl or shift),
                KeyEvent.KEYCODE_INSERT to shift,
            )) {
            assertTrue(press(key, modifiers))
            assertTrue(press(key, modifiers, repeat = 1))
            assertTrue(press(key, modifiers, KeyEvent.ACTION_UP))
        }
        assertEquals(listOf("copy", "paste", "paste"), actions)
    }

    @Test
    fun ctrlCAndNavigationGoToTheTerminal() {
        assertFalse(press(KeyEvent.KEYCODE_C, ctrl))
        assertFalse(press(KeyEvent.KEYCODE_V, ctrl))
        assertFalse(press(KeyEvent.KEYCODE_V, ctrl or shift or KeyEvent.META_ALT_ON))
        assertFalse(press(KeyEvent.KEYCODE_PAGE_UP, shift))
        assertFalse(press(KeyEvent.KEYCODE_PAGE_DOWN, shift))
        assertFalse(press(KeyEvent.KEYCODE_DPAD_RIGHT, shift))
        assertTrue(actions.isEmpty())
    }
}
