package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeysFirstTest {
    private class Below : Activity() {
        val got = mutableListOf<String>()

        override fun dispatchKeyEvent(event: KeyEvent): Boolean {
            got += "key ${event.keyCode}"
            return false
        }

        override fun onProvideKeyboardShortcuts(
            data: MutableList<KeyboardShortcutGroup>?,
            menu: Menu?,
            deviceId: Int,
        ) {
            got += "shortcuts $deviceId"
        }

        override fun onPointerCaptureChanged(hasCapture: Boolean) {
            got += "capture $hasCapture"
        }
    }

    @Test
    fun theActivityGetsEverythingButTheKeysThatWereTaken() {
        val below = Robolectric.buildActivity(Below::class.java).get()
        val first = KeysFirst(below) { it.keyCode == KeyEvent.KEYCODE_1 }
        assertTrue(first.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_1)))
        assertFalse(first.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_2)))
        first.onProvideKeyboardShortcuts(mutableListOf(), null, 4)
        first.onPointerCaptureChanged(true)
        assertEquals(
            listOf("key ${KeyEvent.KEYCODE_2}", "shortcuts 4", "capture true"),
            below.got,
        )
    }
}
