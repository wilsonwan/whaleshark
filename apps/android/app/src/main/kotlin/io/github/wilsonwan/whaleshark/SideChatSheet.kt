package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

internal val pullToOpen = 96.dp
private val fling = 600.dp

internal enum class SheetStop {
    CLOSED,
    HALF,
    FULL,
}

/**
 * Where the sheet of the side chat stands. The [position] is 0 while it is away, 1 at half height
 * and 2 at full height. A pull on the end of the conversation brings it up with the finger.
 */
@Stable
internal class SideChatSheet(stop: SheetStop = SheetStop.CLOSED) {
    var stop by mutableStateOf(stop)
        private set

    var position by mutableFloatStateOf(stop.ordinal.toFloat())
        private set

    /** How far the conversation is pulled up past its end, in pixels. */
    var pulled by mutableFloatStateOf(0f)
        private set

    var held by mutableStateOf(false)
        private set

    private var velocity = 0f
    var moves by mutableIntStateOf(0)
        private set

    var half by mutableFloatStateOf(1f)
        private set

    var full by mutableFloatStateOf(2f)
        private set

    private var enough = 1f
    private var fast = 1f

    val open
        get() = stop != SheetStop.CLOSED

    val visible by derivedStateOf { open || position > 0f }

    val pulling by derivedStateOf { pulled > 0f }

    /** Whether letting go of the pull opens the sheet. */
    val ready by derivedStateOf { pulled >= enough }

    fun measure(half: Float, full: Float, density: Density) {
        this.half = half.coerceAtLeast(1f)
        this.full = full.coerceAtLeast(this.half + 1f)
        with(density) {
            enough = pullToOpen.toPx()
            fast = fling.toPx()
        }
    }

    /** The height of the sheet at a [position], in pixels. */
    fun height(position: Float) =
        if (position <= 1f) half * position else half + (full - half) * (position - 1f)

    private fun positionAt(height: Float) =
        if (height <= half) (height / half).coerceAtLeast(0f)
        else 1f + ((height - half) / (full - half)).coerceAtMost(1f)

    fun show() = go(SheetStop.HALF)

    fun close() = go(SheetStop.CLOSED)

    fun go(next: SheetStop) {
        stop = next
        held = false
        moves++
    }

    fun pull(pixels: Float) {
        held = true
        pulled = (pulled + pixels).coerceIn(0f, full)
        position = positionAt(pulled)
    }

    /** Ends a pull that goes on, and says whether there was one. */
    fun letGo(pixelsPerSecond: Float): Boolean {
        if (!held || open) return false
        velocity = -pixelsPerSecond
        val opens = ready && pixelsPerSecond < fast
        go(
            when {
                !opens -> SheetStop.CLOSED
                position > 1.5f -> SheetStop.FULL
                else -> SheetStop.HALF
            }
        )
        return true
    }

    fun drag(pixels: Float) {
        held = true
        position = positionAt(height(position) - pixels)
    }

    fun release(pixelsPerSecond: Float) {
        if (!held) return
        velocity = -pixelsPerSecond
        val stops = SheetStop.entries
        go(
            when {
                pixelsPerSecond < -fast ->
                    stops.first { it.ordinal > position || it == stops.last() }
                pixelsPerSecond > fast ->
                    stops.last { it.ordinal < position || it == stops.first() }
                else -> stops[position.roundToInt()]
            }
        )
    }

    suspend fun settle() = coroutineScope {
        if (held) return@coroutineScope
        val speed = velocity / half
        velocity = 0f
        launch {
            animate(pulled, 0f, animationSpec = spring(stiffness = Spring.StiffnessMediumLow)) {
                value,
                _ ->
                pulled = value.coerceAtLeast(0f)
            }
        }
        animate(
            position,
            stop.ordinal.toFloat(),
            speed,
            spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 0.001f),
        ) { value, _ ->
            position = value.coerceIn(0f, 2f)
        }
    }

    companion object {
        val saver =
            Saver<SideChatSheet, String>({ it.stop.name }) { name ->
                SideChatSheet(SheetStop.valueOf(name))
            }
    }
}

/**
 * Gives the drag of a conversation to a pull on the [sheet] where the conversation ends. It counts
 * only when the finger came down while [atEnd], so a scroll that runs into the end opens nothing.
 */
private class PullUp(private val sheet: SideChatSheet, private val atEnd: () -> Boolean) :
    NestedScrollConnection {
    private var began = false

    fun touched() {
        began = atEnd()
    }

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (available.y <= 0 || sheet.pulled == 0f || sheet.open) return Offset.Zero
        val back = minOf(available.y, sheet.pulled)
        sheet.pull(-back)
        return Offset(0f, back)
    }

    override fun onPostScroll(
        consumed: Offset,
        available: Offset,
        source: NestedScrollSource,
    ): Offset {
        if (!began || available.y >= 0 || source != NestedScrollSource.UserInput || sheet.open)
            return Offset.Zero
        sheet.pull(-available.y)
        return Offset(0f, available.y)
    }

    override suspend fun onPreFling(available: Velocity) =
        if (sheet.letGo(available.y)) available else Velocity.Zero
}

/** Lets a drag that begins [atEnd] pull the [sheet] up. Without a sheet it does nothing. */
@Composable
internal fun Modifier.pullsUp(sheet: SideChatSheet?, atEnd: () -> Boolean): Modifier {
    val newest by rememberUpdatedState(atEnd)
    if (sheet == null) return this
    val pull = remember(sheet) { PullUp(sheet) { newest() } }
    return clipToBounds().nestedScroll(pull).pointerInput(pull) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            pull.touched()
        }
    }
}

/** Moves the [sheet] with what a drag on its content leaves over, and then with all of it. */
internal class SheetScroll(private val sheet: SideChatSheet) : NestedScrollConnection {
    private var moves = false

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (!moves || source != NestedScrollSource.UserInput) return Offset.Zero
        sheet.drag(available.y)
        return Offset(0f, available.y)
    }

    override fun onPostScroll(
        consumed: Offset,
        available: Offset,
        source: NestedScrollSource,
    ): Offset {
        if (available.y == 0f || source != NestedScrollSource.UserInput) return Offset.Zero
        moves = true
        sheet.drag(available.y)
        return Offset(0f, available.y)
    }

    override suspend fun onPreFling(available: Velocity): Velocity {
        if (!moves) return Velocity.Zero
        moves = false
        sheet.release(available.y)
        return available
    }
}
