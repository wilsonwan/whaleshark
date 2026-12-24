package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex

private val scrollEdge = 24.dp
private val scrollStep = 6.dp

/** Moves the rows of [list] by a long press. The keys of the list are the ids of its rows. */
@Stable
internal class RowDrag(private val list: LazyListState) {
    /** The row under the finger, or null. */
    var row by mutableStateOf<String?>(null)
        private set

    /** The ids in the order they have while the finger moves one, or null. */
    var order by mutableStateOf<List<String>?>(null)
        private set

    private var first = emptyList<String>()
    private var top by mutableFloatStateOf(0f)

    private fun placed(id: String?): LazyListItemInfo? =
        list.layoutInfo.visibleItemsInfo.find { it.key == id }

    fun start(id: String, ids: List<String>) {
        val item = placed(id) ?: return
        top = item.offset.toFloat()
        first = ids
        order = ids
        row = id
    }

    fun drag(by: Float) {
        val height = placed(row)?.size ?: return
        val end = (list.layoutInfo.viewportEndOffset - height).coerceAtLeast(0)
        top = (top + by).coerceIn(0f, end.toFloat())
    }

    /** Trades places with a neighbour once the row covers more than half of it. */
    private fun settle() {
        val ids = order ?: return
        val at = ids.indexOf(row)
        val own = placed(row)?.takeIf { it.index == at } ?: return
        fun middle(item: LazyListItemInfo) = item.offset + item.size / 2f
        val below = placed(ids.getOrNull(at + 1))
        val above = placed(ids.getOrNull(at - 1))
        val to =
            when {
                below != null && top + own.size > middle(below) -> at + 1
                above != null && top < middle(above) -> at - 1
                else -> return
            }
        order = ids.toMutableList().apply { add(to, removeAt(at)) }
        keepPlace()
    }

    /**
     * Keeps the list where it is while its rows change places. A lazy list otherwise follows the
     * row that was first.
     */
    fun keepPlace() =
        list.requestScrollToItem(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)

    suspend fun follow(edge: Float, step: Float) {
        while (row != null) {
            withFrameNanos {}
            settle()
            val height = placed(row)?.size ?: continue
            val room = list.layoutInfo.viewportEndOffset
            if (top < edge && list.canScrollBackward) list.scrollBy(-step)
            else if (top + height > room - edge && list.canScrollForward) list.scrollBy(step)
        }
    }

    /** Ends the move, and gives the ids in their new order when it changed something. */
    fun end(): List<String>? {
        val changed = order?.takeIf { it != first }
        cancel()
        return changed
    }

    fun cancel() {
        row = null
        order = null
    }

    fun shift(id: String) = placed(row?.takeIf { it == id })?.let { top - it.offset } ?: 0f
}

@Composable
internal fun rememberRowDrag(list: LazyListState): RowDrag {
    val drag = remember(list) { RowDrag(list) }
    val density = LocalDensity.current
    if (drag.row != null)
        LaunchedEffect(drag) {
            with(density) { drag.follow(scrollEdge.toPx(), scrollStep.toPx()) }
        }
    return drag
}

/** Lets a long press take the row [id] of [ids] to another place, told to [moved] at the end. */
@Composable
internal fun Modifier.movedBy(
    drag: RowDrag,
    id: String,
    ids: List<String>,
    moved: (List<String>) -> Unit,
): Modifier {
    val haptic = LocalHapticFeedback.current
    val all by rememberUpdatedState(ids)
    val tell by rememberUpdatedState(moved)
    return pointerInput(drag, id) {
        detectDragGesturesAfterLongPress(
            onDragStart = {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                drag.start(id, all)
            },
            onDragEnd = { drag.end()?.let(tell) },
            onDragCancel = drag::cancel,
        ) { change, by ->
            change.consume()
            drag.drag(by.y)
        }
    }
}

/** Draws the row [id] under the finger while it is held. */
internal fun Modifier.held(drag: RowDrag, id: String) =
    zIndex(if (drag.row == id) 1f else 0f).graphicsLayer { translationY = drag.shift(id) }
