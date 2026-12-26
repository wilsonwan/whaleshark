package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput

internal class RunPress {
    var held by mutableStateOf<List<ForgeEntry>?>(null)
        private set

    @Composable
    fun watch(rows: List<ForgeEntry>): Modifier {
        val current by rememberUpdatedState(rows)
        return Modifier.pointerInput(this) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                held = current
                try {
                    while (awaitPointerEvent().changes.any { it.pressed }) {}
                } finally {
                    held = null
                }
            }
        }
    }
}
