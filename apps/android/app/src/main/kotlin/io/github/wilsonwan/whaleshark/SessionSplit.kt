package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp

private val swipeDistance = 48.dp
private val narrowest = 208.dp

/** What the list has to respect in its window. */
internal data class ListBeside(
    /** The room that must remain right of the list. */
    val leaves: Dp,
    /** Its width until the person drags it, or null for half of the window. */
    val usual: Dp? = null,
    /** Whether something has taken its place. */
    val covered: Boolean = false,
    /** What a page beside the conversation takes of the room right of the list. */
    val taken: (room: Dp) -> Dp = noRoom,
)

private val noRoom: (Dp) -> Dp = { 0.dp }
private val alone = ListBeside(272.dp)

internal fun ListBeside.widest(window: Dp) = maxOf(narrowest, window - railWidth - leaves)

/** The width of a list that the person gave the width [stored], which is 0 until then. */
internal fun ListBeside.width(window: Dp, stored: Dp): Dp {
    val wanted = stored.takeIf { it > 0.dp } ?: usual ?: (window / 2 - railWidth + paneGap)
    return wanted.coerceIn(narrowest, widest(window))
}

internal class SessionListPreference(hidden: Boolean = false, width: Float = 0f) {
    var hidden by mutableStateOf(hidden)
    var width by mutableFloatStateOf(width)

    companion object {
        val saver =
            listSaver<SessionListPreference, Any>(
                save = { listOf(it.hidden, it.width) },
                restore = { SessionListPreference(it[0] as Boolean, it[1] as Float) },
            )
    }
}

@Composable
internal fun rememberSessionSplit(window: Dp, beside: ListBeside? = null): SessionSplit {
    val preference =
        rememberSaveable(saver = SessionListPreference.saver) { SessionListPreference() }
    val split = remember(window, beside) { SessionSplit(preference, window, beside ?: alone) }
    LaunchedEffect(split, split.hidden, split.dragging, split.releases) {
        if (!split.dragging) split.settle()
    }
    return split
}

@Stable
internal class SessionSplit(
    private val preference: SessionListPreference,
    private val window: Dp,
    private val beside: ListBeside,
) {
    private val minimum = narrowest
    private val maximum = beside.widest(window)
    private val preferred
        get() = beside.width(window, preference.width.dp)

    var hidden by preference::hidden
    var dragging by mutableStateOf(false)
        private set

    var releases by mutableIntStateOf(0)
        private set

    var content by mutableStateOf(preferred)
        private set

    var visible by mutableStateOf(if (hidden) 0.dp else preferred)
        private set

    val mounted by derivedStateOf { visible > 0.dp || !hidden || dragging }
    val compact by derivedStateOf {
        val room = window - railWidth - if (beside.covered) 0.dp else visible
        room - beside.taken(room) < 360.dp
    }

    suspend fun settle() {
        val target = if (hidden) 0.dp else preferred
        if (!hidden) content = preferred
        if (visible == target) return
        animate(visible.value, target.value, animationSpec = tween(300)) { value, _ ->
            visible = value.dp
        }
    }

    fun start() {
        dragging = true
        if (hidden) content = preferred
    }

    fun move(amount: Dp, resize: Boolean) {
        visible = (visible + amount).coerceIn(0.dp, if (resize) maximum else preferred)
        if (resize) content = maxOf(minimum, visible)
    }

    fun release() {
        hidden = visible < minimum - swipeDistance
        if (!hidden) preference.width = content.value
        dragging = false
        releases++
    }

    fun endSwipe(toggle: Boolean) {
        if (toggle) hidden = !hidden
        dragging = false
        releases++
    }

    fun offset() = railWidth + visible
}

internal fun Modifier.sessionListPane(split: SessionSplit) =
    clipToBounds().layout { child, constraints ->
        val full = split.content.roundToPx()
        val width = split.visible.roundToPx()
        val pane = child.measure(constraints.copy(minWidth = full, maxWidth = full))
        layout(width, pane.height) { pane.placeRelative(width - full, 0) }
    }

@Composable
internal fun BoxScope.SessionGrip(split: SessionSplit) {
    val density = LocalDensity.current
    Box(
        Modifier.align(Alignment.CenterStart)
            .offset { IntOffset((split.offset() - 24.dp).roundToPx(), 0) }
            .size(48.dp, 80.dp)
            .draggable(
                rememberDraggableState { split.move(with(density) { it.toDp() }, resize = true) },
                Orientation.Horizontal,
                onDragStarted = { split.start() },
                onDragStopped = { split.release() },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(3.dp, 36.dp)
                .testTag("session-list-grip")
                .background(
                    MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.25f),
                    CircleShape,
                )
        )
    }
}

internal fun Modifier.listEdgeSwipe(split: SessionSplit) =
    pointerInput(split, split.hidden) {
        val edge = if (split.hidden) 48.dp.toPx() else 16.dp.toPx()
        val threshold = swipeDistance.toPx()
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (down.position.x > edge) return@awaitEachGesture
            val direction = if (split.hidden) 1 else -1
            val drag =
                awaitHorizontalTouchSlopOrCancellation(down.id) { change, _ ->
                    change.consume()
                } ?: return@awaitEachGesture
            var distance = drag.position.x - down.position.x
            split.start()
            var toggle = false
            try {
                split.move(distance.toDp(), resize = false)
                val finished =
                    horizontalDrag(drag.id) {
                        val dx = it.positionChange().x
                        distance += dx
                        split.move(dx.toDp(), resize = false)
                        it.consume()
                    }
                toggle = finished && distance * direction > threshold
            } finally {
                split.endSwipe(toggle)
            }
        }
    }
