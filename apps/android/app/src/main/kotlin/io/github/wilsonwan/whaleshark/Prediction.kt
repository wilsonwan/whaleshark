package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.unit.dp

/** The message the agent predicts the person sends next, shown in the empty message box. */
internal class Prediction(val text: String, val accept: () -> Unit, val dismiss: () -> Unit)

/** Android's back gesture starts at either side of the window, so swipes start further in. */
private val EDGE_MARGIN = 32.dp
private val SWIPE_DISTANCE = 48.dp

/**
 * A swipe to the right accepts the current prediction, and one to the left dismisses it. A swipe
 * that starts within [EDGE_MARGIN] of either side of a window [windowWidth] pixels wide is left
 * alone.
 */
internal fun Modifier.predictionSwipes(
    windowWidth: Int,
    placed: () -> LayoutCoordinates?,
    current: () -> Prediction?,
) =
    pointerInput(windowWidth) {
        val margin = EDGE_MARGIN.toPx()
        val distance = SWIPE_DISTANCE.toPx()
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (current() == null) return@awaitEachGesture
            val x = placed()?.localToWindow(down.position)?.x ?: return@awaitEachGesture
            if (x < margin || x > windowWidth - margin) return@awaitEachGesture
            var moved = 0f
            val drag =
                awaitHorizontalTouchSlopOrCancellation(down.id) { change, over ->
                    change.consume()
                    moved = over
                } ?: return@awaitEachGesture
            horizontalDrag(drag.id) {
                moved += it.positionChange().x
                it.consume()
            }
            val prediction = current() ?: return@awaitEachGesture
            when {
                moved >= distance -> prediction.accept()
                moved <= -distance -> prediction.dismiss()
            }
        }
    }
