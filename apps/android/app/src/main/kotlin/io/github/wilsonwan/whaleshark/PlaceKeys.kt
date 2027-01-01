package io.github.wilsonwan.whaleshark

import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.Window
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay

internal const val PLACES = 9

/** In milliseconds. */
internal const val NUMBERS_AFTER = 300L

private val ctrlKeys = setOf(KeyEvent.KEYCODE_CTRL_LEFT, KeyEvent.KEYCODE_CTRL_RIGHT)

/** Window shortcuts for the session list and its command palette. */
internal class PlaceKeys {
    /** Whether Ctrl is down, and nothing but numbers was pressed with it. */
    var held by mutableStateOf(false)
        private set

    /** Gets the number of a row, counted from 1. */
    var go: (Int) -> Unit = {}

    var palette: (() -> Boolean)? = null

    private val taken = mutableSetOf<Int>()

    /** Returns whether the page does not get the key. */
    fun take(event: KeyEvent): Boolean {
        val code = event.keyCode
        if (event.action == KeyEvent.ACTION_UP) {
            if (code in ctrlKeys) held = false
            return taken.remove(code)
        }
        if (event.action != KeyEvent.ACTION_DOWN) return false
        val isCtrlAlone =
            KeyEvent.metaStateHasNoModifiers(event.metaState and KeyEvent.META_CTRL_MASK.inv())
        if (code in ctrlKeys) {
            if (event.repeatCount == 0) held = isCtrlAlone
            return false
        }
        if (code == KeyEvent.KEYCODE_K && isCtrlAlone && event.isCtrlPressed) {
            held = false
            if (event.repeatCount == 0 && palette?.invoke() == true) taken += code
            return code in taken
        }
        val place = placeOf(code)
        if (place == null || !isCtrlAlone || !event.isCtrlPressed) {
            held = false
            return false
        }
        taken += code
        if (event.repeatCount == 0) go(place)
        return true
    }

    /** Forgets the keys that are down, whose release goes to another window. */
    fun leave() {
        held = false
        taken.clear()
    }
}

/**
 * Offers each key of a window to [take] before [below], the activity, gets it. An activity of
 * AndroidX may not take keys first itself, because its own function for that is not public.
 */
internal class KeysFirst(
    private val below: Window.Callback,
    private val take: (KeyEvent) -> Boolean,
) : Window.Callback by below {
    override fun dispatchKeyEvent(event: KeyEvent) = take(event) || below.dispatchKeyEvent(event)

    // Kotlin does not hand over functions that have a body in the Java interface.
    override fun onProvideKeyboardShortcuts(
        data: MutableList<KeyboardShortcutGroup>?,
        menu: Menu?,
        deviceId: Int,
    ) = below.onProvideKeyboardShortcuts(data, menu, deviceId)

    override fun onPointerCaptureChanged(hasCapture: Boolean) =
        below.onPointerCaptureChanged(hasCapture)
}

internal fun placeOf(code: Int) =
    when (code) {
        in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 -> code - KeyEvent.KEYCODE_0
        in KeyEvent.KEYCODE_NUMPAD_1..KeyEvent.KEYCODE_NUMPAD_9 -> code - KeyEvent.KEYCODE_NUMPAD_0
        else -> null
    }

@Composable
internal fun numbersShown(held: Boolean): Boolean {
    var waited by remember { mutableStateOf(false) }
    LaunchedEffect(held) {
        waited = false
        if (held) {
            delay(NUMBERS_AFTER)
            waited = true
        }
    }
    return held && waited
}
