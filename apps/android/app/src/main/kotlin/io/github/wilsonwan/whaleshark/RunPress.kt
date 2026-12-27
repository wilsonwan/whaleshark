package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput

/** Keeps the rows as they are while a finger is down, so that a press reaches the row it was on. */
internal class RunPress {
    /** The rows that the list shows now. */
    var shown: List<ForgeEntry> = emptyList()

    var held by mutableStateOf<List<ForgeEntry>?>(null)
}

internal fun Modifier.holdsRows(press: RunPress): Modifier =
    pointerInput(press) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            press.held = press.shown
            try {
                while (awaitPointerEvent().changes.any { it.pressed }) {}
            } finally {
                press.held = null
            }
        }
    }
