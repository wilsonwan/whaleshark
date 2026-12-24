package io.github.wilsonwan.whaleshark

import android.view.MotionEvent
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.*
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.motionEventSpy
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity

/** Longer than the panel takes to grow, so that a tap for what stood there before is over. */
internal const val ANSWER_DELAY = 600L
private const val KEYBOARD_REST = 300L

internal const val COVERED = "Another app covers this request. Close it to answer."

/** Decides which touches may reach a request. */
internal class AnswerGuard {
    var ready = false

    /** Whether the last touch came through the window of another app. */
    var covered by mutableStateOf(false)
}

/** Lets touches in once the panel and the keyboard have stood still for a moment. */
@Composable
internal fun rememberAnswerGuard(request: Any?): AnswerGuard {
    val guard = remember(request) { AnswerGuard() }
    val density = LocalDensity.current
    val keyboard = WindowInsets.ime
    LaunchedEffect(guard) {
        val opened = withFrameMillis { it }
        var moved = opened - KEYBOARD_REST
        var height = keyboard.getBottom(density)
        while (!guard.ready) {
            val now = withFrameMillis { it }
            val next = keyboard.getBottom(density)
            if (next != height) moved = now
            height = next
            guard.ready = now - opened >= ANSWER_DELAY && now - moved >= KEYBOARD_REST
        }
    }
    return guard
}

/** Drops a gesture as a whole when it began too early or under another app's window. */
@OptIn(ExperimentalComposeUiApi::class)
internal fun Modifier.guarded(guard: AnswerGuard): Modifier = motionEventSpy {
    if (it.actionMasked == MotionEvent.ACTION_DOWN)
        guard.covered = it.flags and MotionEvent.FLAG_WINDOW_IS_OBSCURED != 0
}
    .pointerInput(guard) {
        awaitPointerEventScope {
            var dropped = !guard.ready
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val others = event.changes.any { it.previousPressed }
                if (!others && event.changes.any { it.changedToDownIgnoreConsumed() })
                    dropped = !guard.ready || guard.covered
                if (dropped) event.changes.forEach { it.consume() }
            }
        }
    }
