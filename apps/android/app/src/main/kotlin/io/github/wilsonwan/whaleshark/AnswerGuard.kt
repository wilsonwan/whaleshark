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
import kotlin.math.abs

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
    LaunchedEffect(guard) { guard.settle { keyboard.getBottom(density) } }
    return guard
}

/** Returns once nothing has moved for long enough. The [keyboard] is as high as it is now. */
private suspend fun AnswerGuard.settle(keyboard: () -> Int) {
    val opened = withFrameMillis { it }
    var moved = opened - KEYBOARD_REST
    var height = keyboard()
    while (!ready) {
        val now = withFrameMillis { it }
        val next = keyboard()
        if (next != height) moved = now
        height = next
        ready = now - opened >= ANSWER_DELAY && now - moved >= KEYBOARD_REST
    }
}

/**
 * Whether a card or a panel among other rows has stood still on the screen, so that a press is
 * meant for it. It moves when both its edges do, unless the person scrolls. It stays known while
 * the card is off the page.
 */
@Stable
internal class CardRest {
    val guard = AnswerGuard()
    private var begun by mutableIntStateOf(0)
    private var top = Float.NaN
    private var bottom = Float.NaN

    private var shown: Any? = null

    fun begin() {
        guard.ready = false
        begun++
    }

    /** Starts anew when there is something else to press than before. */
    fun shows(what: Any) {
        if (shown != null && shown != what) begin()
        shown = what
    }

    fun placed(top: Float, bottom: Float, scrolls: Boolean) {
        val comes = this.top.isNaN()
        val moved = abs(top - this.top) >= 1 && abs(bottom - this.bottom) >= 1
        this.top = top
        this.bottom = bottom
        if (!scrolls && (moved || comes && guard.ready)) begin()
    }

    fun left() {
        top = Float.NaN
        bottom = Float.NaN
    }

    @Composable
    fun Settles() {
        val density = LocalDensity.current
        val keyboard = WindowInsets.ime
        LaunchedEffect(this, begun) { guard.settle { keyboard.getBottom(density) } }
        DisposableEffect(this) { onDispose(::left) }
    }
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
