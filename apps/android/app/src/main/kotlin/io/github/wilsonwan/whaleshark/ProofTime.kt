package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val side = 8.dp
private val snap = 10.dp

/** Play, the line of time with a dot for each of the [moments], the time, and the sound. */
@Composable
internal fun ProofControls(
    player: ProofPlayer,
    duration: Long,
    moments: List<Long>,
    sound: Boolean,
    enabled: Boolean,
    chooseSound: (Boolean) -> Unit,
) =
    Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(
            if (player.playing) LineIcons.pause else LineIcons.play,
            if (player.playing) "Pause" else "Play",
            "proof-play",
            enabled = enabled,
            onClick = player::toggle,
        )
        TimeLine(player.at, duration, moments, enabled, Modifier.weight(1f), player::seek)
        Text(
            "${momentText(player.at)} / ${momentText(duration)}",
            Modifier.padding(horizontal = 6.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            softWrap = false,
            style = MaterialTheme.typography.bodySmall,
        )
        IconAction(
            if (sound) LineIcons.volume2 else LineIcons.volumeX,
            if (sound) "Turn the voice off" else "Turn the voice on",
            "proof-sound",
        ) {
            chooseSound(!sound)
        }
    }

@Composable
internal fun TimeLine(
    at: Long,
    duration: Long,
    moments: List<Long>,
    enabled: Boolean,
    modifier: Modifier,
    seek: (Long) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val dot = markColors().fill
    val dots by rememberUpdatedState(moments)
    val go by rememberUpdatedState(seek)
    val touch =
        if (!enabled) Modifier
        else
            Modifier.pointerInput(duration) {
                val from = side.toPx()
                val length = (size.width - 2 * from).coerceAtLeast(1f)
                fun moment(x: Float) = ((x - from) / length * duration).toLong()
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    val near = (snap.toPx() / length * duration).toLong()
                    val touched = moment(down.position.x)
                    val close = dots.minByOrNull { kotlin.math.abs(it - touched) }
                    go(close?.takeIf { kotlin.math.abs(it - touched) <= near } ?: touched)
                    drag(down.id) {
                        it.consume()
                        go(moment(it.position.x))
                    }
                }
            }
    Canvas(
        modifier.height(touchTarget).testTag("proof-time").then(touch).semantics {
            contentDescription = "Time"
            stateDescription = "${momentText(at)} of ${momentText(duration)}"
            progressBarRangeInfo =
                ProgressBarRangeInfo(at.toFloat(), 0f..duration.toFloat().coerceAtLeast(1f))
            if (enabled)
                setProgress("Go to") {
                    go(it.toLong())
                    true
                }
            else disabled()
        }
    ) {
        val from = side.toPx()
        val length = size.width - 2 * from
        fun place(moment: Long) =
            Offset(
                from + length * (if (duration == 0L) 0f else moment.toFloat() / duration),
                size.height / 2,
            )
        val line = 4.dp.toPx()
        drawLine(colors.outlineVariant, place(0), place(duration), line, StrokeCap.Round)
        drawLine(colors.primary, place(0), place(at), line, StrokeCap.Round)
        drawCircle(colors.primary, 6.dp.toPx(), place(at))
        for (moment in moments) {
            drawCircle(colors.surface, 7.dp.toPx(), place(moment))
            drawCircle(dot, 5.dp.toPx(), place(moment))
        }
    }
}
