package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

internal val pinHandleSize = 56.dp

internal class PinLine(val drop: PinDrop, val y: Int)

private class HeldPin(val board: PinBoard, val row: HomeRow)

internal class PinDrag(
    private val list: LazyListState,
    private val board: () -> PinBoard,
    private val move: (PinBoard, HomeRow, PinDrop) -> Unit,
) {
    private var held by mutableStateOf<HeldPin?>(null)
    private var point by mutableStateOf(Offset.Zero)
    val row
        get() = held?.row

    val y
        get() = point.y.roundToInt()

    private fun at(y: Float) =
        list.layoutInfo.visibleItemsInfo.find { y >= it.offset && y < it.offset + it.size }

    fun start(down: Offset): Boolean {
        val key = at(down.y)?.key as? String ?: return false
        val before = board()
        val row = before.rows[key] ?: return false
        held = HeldPin(before, row)
        point = down
        return true
    }

    fun drag(to: Offset) {
        point = to
    }

    fun destination(): PinLine? {
        val before = held?.board ?: return null
        val size = list.layoutInfo.viewportSize
        if (point.x !in 0f..size.width.toFloat() || y !in 0 until size.height) return null
        val item = at(point.y) ?: return null
        if (item.key == "Pinned")
            return PinLine(PinDrop(before.pins.firstOrNull()), item.offset + item.size)
        if (item.key == "Active" && point.y < item.offset + item.size / 2f)
            return PinLine(PinDrop(before.pins.lastOrNull(), true), item.offset)
        val target = before.pins.find { it.key == item.key } ?: return null
        val after = point.y >= item.offset + item.size / 2f
        return PinLine(PinDrop(target, after), item.offset + if (after) item.size else 0)
    }

    suspend fun scroll(edge: Float, step: Float) {
        while (held != null) {
            withFrameNanos {}
            if (point.y < edge && list.canScrollBackward) list.scrollBy(-step)
            else if (point.y > list.layoutInfo.viewportEndOffset - edge && list.canScrollForward)
                list.scrollBy(step)
        }
    }

    fun drop() {
        val from = held ?: return
        val line = destination() ?: return
        move(from.board, from.row, line.drop)
    }

    fun cancel() {
        held = null
    }
}

@Composable
internal fun rememberPinDrag(
    list: LazyListState,
    board: PinBoard,
    move: (PinBoard, HomeRow, PinDrop) -> Unit,
): PinDrag {
    val latest by rememberUpdatedState(board)
    val place by rememberUpdatedState(move)
    val drag =
        remember(list) { PinDrag(list, { latest }) { from, row, drop -> place(from, row, drop) } }
    val density = LocalDensity.current
    if (drag.row != null)
        LaunchedEffect(drag) { with(density) { drag.scroll(40.dp.toPx(), 8.dp.toPx()) } }
    return drag
}

@Composable
internal fun Modifier.pinHandles(drag: PinDrag): Modifier {
    val direction = LocalLayoutDirection.current
    return pointerInput(drag, direction) {
        awaitEachGesture {
            val first = awaitFirstDown(pass = PointerEventPass.Initial)
            val edge =
                if (direction == LayoutDirection.Ltr) size.width - first.position.x
                else first.position.x
            if (edge > pinHandleSize.toPx() || !drag.start(first.position)) return@awaitEachGesture
            first.consume()
            try {
                var moved = false
                while (true) {
                    val change =
                        awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull() ?: break
                    if (change.id != first.id || change.isConsumed) break
                    if (
                        (change.position - first.position).getDistance() >
                            viewConfiguration.touchSlop
                    )
                        moved = true
                    drag.drag(change.position)
                    if (change.changedToUp()) {
                        change.consume()
                        if (moved) drag.drop()
                        break
                    }
                    change.consume()
                }
            } finally {
                drag.cancel()
            }
        }
    }
}

@Composable
internal fun PinPreview(drag: PinDrag, line: PinLine?) {
    val row = drag.row ?: return
    Surface(
        Modifier.offset { IntOffset(0, drag.y - 26.dp.roundToPx()) }
            .fillMaxWidth()
            .padding(horizontal = 12.dp),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.secondaryContainer,
        shadowElevation = 4.dp,
    ) {
        Text(
            row.row.title,
            Modifier.padding(14.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
    if (line != null)
        Box(
            Modifier.offset { IntOffset(0, line.y) }
                .testTag("pin-destination")
                .fillMaxWidth()
                .height(3.dp)
                .background(MaterialTheme.colorScheme.primary)
        )
}
