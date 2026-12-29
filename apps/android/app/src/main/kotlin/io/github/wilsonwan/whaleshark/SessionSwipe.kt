package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val pinAt = 88.dp
private val fling = 400.dp
private val narrowest = 76.dp
private const val ARCHIVE_SHARE = 0.6f
private const val OFF_ALPHA = 0.38f
private const val RESISTANCE = 0.25f

/** After this, a row that still stands in the list, as in a search, comes back into it. */
private const val STAYS_MS = 600L

/** Something that a swipe of a row can do. */
internal interface SwipeChoice {
    val name: String
    val label: String
    val icon: ImageVector
}

/**
 * What a swipe of a row does. [far] is what a swipe all the way to the end does, and [off] what
 * looks as if it were off, which says why when it is pressed.
 */
internal class SwipeSides<A : SwipeChoice>(
    val start: A?,
    val end: List<A>,
    val far: A?,
    val off: Set<A> = emptySet(),
) {
    val any
        get() = start != null || end.isNotEmpty()
}

internal fun swipeSides(choices: List<RowAction>, running: Boolean): SwipeSides<RowAction> {
    val end =
        listOf(RowAction.SNOOZE, RowAction.WAKE, RowAction.ARCHIVE).filter {
            it in choices && (it != RowAction.ARCHIVE || !running)
        }
    return SwipeSides(
        listOf(RowAction.PIN, RowAction.UNPIN).find { it in choices },
        end,
        RowAction.ARCHIVE.takeIf { it in end },
    )
}

/** The rows of one list. At most one of them stands open. */
@Stable
internal class Swipes {
    var open by mutableStateOf<Any?>(null)

    /** The row that the finger came down on last. */
    var touched: Any? = null
}

@Composable
internal fun rememberSwipes(list: LazyListState): Swipes {
    val swipes = remember(list) { Swipes() }
    LaunchedEffect(list) {
        snapshotFlow { list.isScrollInProgress }.collect { if (it) swipes.open = null }
    }
    return swipes
}

/** The [offset] of a row is positive toward the end of the line, in either reading direction. */
@Stable
private class SwipeState(private val swipes: Swipes, private val key: Any) {
    var offset by mutableFloatStateOf(0f)
        private set

    val away by derivedStateOf { offset != 0f }

    val isOpen
        get() = swipes.open == key

    /** The width of the buttons at the end, once they were laid out. */
    var buttons = 0f
    var width = 0f
    private var pulled = 0f
    private var leaving = false
    private var motion: Job? = null

    fun start() {
        motion?.cancel()
        leaving = false
        pulled = offset
        if (!isOpen) swipes.open = null
    }

    fun drag(by: Float, sides: SwipeSides<*>) {
        pulled += by
        val open = isOpen
        offset =
            when {
                pulled > 0 -> if (sides.start == null || open) 0f else pulled
                sides.end.isEmpty() -> 0f
                sides.far != null || -pulled <= buttons -> pulled
                else -> -buttons + (pulled + buttons) * RESISTANCE
            }.coerceIn(-width, width)
    }

    fun far(sides: SwipeSides<*>) =
        sides.far != null && -offset >= maxOf(width * ARCHIVE_SHARE, buttons * 1.25f)

    fun rest(scope: CoroutineScope, open: Boolean, velocity: Float = 0f) {
        leaving = false
        if (open) swipes.open = key else if (isOpen) swipes.open = null
        move(scope, if (open) -buttons else 0f, velocity)
    }

    /** Another row opened, or the list moved. */
    fun close(scope: CoroutineScope) {
        if (offset < 0 && !leaving) rest(scope, false)
    }

    fun leave(scope: CoroutineScope) {
        leaving = true
        if (isOpen) swipes.open = null
        move(scope, -width, 0f)
    }

    private fun move(scope: CoroutineScope, to: Float, velocity: Float) {
        motion?.cancel()
        motion = scope.launch {
            animate(
                offset,
                to,
                velocity,
                spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 0.5f),
            ) { value, _ ->
                offset = value
            }
        }
    }
}

/**
 * Lets a sideways drag move a row off the actions that lie beside it. A drag to a side without an
 * action is left to what is around the row. [act] is told what became of the action through its
 * second argument.
 */
@Composable
internal fun <A : SwipeChoice> SwipeRow(
    swipes: Swipes,
    key: Any,
    sides: SwipeSides<A>,
    act: (action: A, done: (succeeded: Boolean) -> Unit) -> Unit,
    row: @Composable (openedOr: (() -> Unit) -> Unit) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val state = remember(swipes, key) { SwipeState(swipes, key) }
    val current by rememberUpdatedState(sides)
    val perform by rememberUpdatedState(act)
    val haptic = LocalHapticFeedback.current
    val fast = with(LocalDensity.current) { fling.toPx() }
    val pin = with(LocalDensity.current) { pinAt.toPx() }
    val side = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1 else 1
    val armed by
        remember(state) {
            derivedStateOf { state.offset >= pin || state.far(current) }
        }
    LaunchedEffect(state) {
        snapshotFlow { state.isOpen }.collect { if (!it) state.close(scope) }
    }
    fun far(action: A) {
        state.leave(scope)
        perform(action) { succeeded ->
            scope.launch {
                if (succeeded) delay(STAYS_MS)
                state.rest(scope, false)
            }
        }
    }
    Box(
        Modifier.clipToBounds()
            .layout { content, constraints ->
                val placed = content.measure(constraints)
                state.width = placed.width.toFloat()
                layout(placed.width, placed.height) { placed.place(0, 0) }
            }
            .pointerInput(state, side) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    swipes.touched = key
                    if (!current.any) return@awaitEachGesture
                    val opened = state.isOpen
                    var over = 0f
                    val first =
                        awaitHorizontalTouchSlopOrCancellation(down.id) { change, by ->
                            val way = by * side
                            val has =
                                if (way > 0) current.start != null else current.end.isNotEmpty()
                            if (opened || has) {
                                change.consume()
                                over = way
                            }
                        } ?: return@awaitEachGesture
                    val tracker = VelocityTracker()
                    var passed = false
                    state.start()
                    state.drag(over, current)
                    tracker.addPointerInputChange(first)
                    val finished =
                        horizontalDrag(first.id) { change ->
                            tracker.addPointerInputChange(change)
                            state.drag(change.positionChange().x * side, current)
                            change.consume()
                            if (armed != passed) {
                                passed = armed
                                haptic.performHapticFeedback(
                                    if (passed) HapticFeedbackType.GestureThresholdActivate
                                    else HapticFeedbackType.SegmentTick
                                )
                            }
                        }
                    val velocity = tracker.calculateVelocity().x * side
                    val start = current.start
                    val end = current.far
                    when {
                        !finished -> state.rest(scope, false)
                        start != null && state.offset >= pin -> {
                            state.rest(scope, false, velocity)
                            perform(start) {}
                        }
                        end != null && state.far(current) -> far(end)
                        state.offset < 0 ->
                            state.rest(
                                scope,
                                when {
                                    velocity > fast -> false
                                    velocity < -fast -> true
                                    else -> -state.offset > state.buttons / 2
                                },
                                velocity,
                            )
                        else -> state.rest(scope, false, velocity)
                    }
                }
            }
    ) {
        if (state.away) {
            sides.start?.let { action ->
                Row(
                    Modifier.matchParentSize().beside(state, end = false),
                    horizontalArrangement = Arrangement.End,
                ) {
                    SwipeAction(action, armed, off = false, Modifier.weight(1f)) {}
                }
            }
            if (sides.end.isNotEmpty())
                Row(Modifier.matchParentSize().beside(state, end = true)) {
                    for (action in sides.end) {
                        val last = action == sides.end.last()
                        SwipeAction(
                            action,
                            armed && action == sides.far,
                            action in sides.off,
                            if (last) Modifier.weight(1f) else Modifier,
                        ) {
                            if (action == sides.far) far(action)
                            else {
                                state.rest(scope, false)
                                perform(action) {}
                            }
                        }
                    }
                }
        }
        Box(Modifier.graphicsLayer { translationX = state.offset * side }) {
            row { open -> if (state.isOpen) state.rest(scope, false) else open() }
        }
    }
}

/** Lays the actions against the row, as wide as the place it left or as they need. */
private fun Modifier.beside(state: SwipeState, end: Boolean) = layout { actions, constraints ->
    val height = constraints.maxHeight
    val natural = actions.maxIntrinsicWidth(height).coerceAtMost(constraints.maxWidth)
    if (end) state.buttons = natural.toFloat()
    val shown = if (end) -state.offset else state.offset
    val width = maxOf(natural, shown.roundToInt()).coerceAtMost(constraints.maxWidth)
    val placed = actions.measure(Constraints.fixed(width, height))
    layout(constraints.maxWidth, height) {
        val left = state.offset.roundToInt()
        placed.placeRelative(if (end) constraints.maxWidth + left else left - width, 0)
    }
}

@Composable
private fun SwipeAction(
    action: SwipeChoice,
    armed: Boolean,
    off: Boolean,
    modifier: Modifier,
    click: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val ink = if (armed) colors.surfaceBright else colors.onSurface
    Column(
        modifier
            .fillMaxHeight()
            .padding(horizontal = 3.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(rowCorner))
            .background(if (armed) colors.onSurface else colors.surfaceContainer)
            .clickable(role = Role.Button, onClick = click)
            .testTag("swipe-${action.name}")
            .widthIn(min = narrowest)
            .padding(horizontal = if (LocalDensity.current.fontScale > LARGE_TEXT) 4.dp else 10.dp)
            .alpha(if (off) OFF_ALPHA else 1f),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Icon(action.icon, contentDescription = null, Modifier.size(20.dp), tint = ink)
        Text(
            action.label,
            Modifier.padding(top = 2.dp),
            color = ink,
            maxLines = 1,
            softWrap = false,
            style = MaterialTheme.typography.labelMedium,
        )
    }
}
