package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay

internal const val LOW_PERCENT = 15

/** An amount with its name, a bar from 0 to 1 and a muted [note] under it. */
@Composable
internal fun Meter(
    name: String,
    figure: String?,
    share: Float?,
    color: Color,
    warns: Boolean,
    note: String?,
) {
    Column(
        Modifier.fillMaxWidth().padding(bottom = 10.dp).semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(5.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            Text(name, Modifier.weight(1f))
            if (figure != null)
                Text(
                    figure,
                    color =
                        if (warns) LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
                        else Color.Unspecified,
                    fontWeight = FontWeight.Medium,
                )
        }
        if (share != null) Track(share, color)
        if (note != null) Muted(note)
    }
}

@Composable
internal fun limitReset(windows: List<LimitWindow>): Long? {
    var passed by remember { mutableStateOf<Long?>(null) }
    val opened = remember { System.currentTimeMillis() }
    val since = passed ?: opened
    val next = windows.mapNotNull { it.resetsAt }.filter { it > since }.minOrNull()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(next, lifecycle) {
        if (next == null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            delay(next - System.currentTimeMillis())
            passed = next
        }
    }
    return passed
}

/** What is left of one usage limit of [agent], and when it starts anew. */
@Composable
internal fun LimitPart(
    agent: String,
    window: LimitWindow,
    now: Long,
    color: Color = agentColor(agent),
    detail: TimeWords? = null,
) {
    val reset = window.resetsAt?.takeIf { it > now }
    val used = if (window.resetsAt != null && reset == null) null else window.percentUsed
    val left = used?.let { Math.round((100 - it) * 10) / 10.0 }
    val low = left != null && left < LOW_PERCENT
    Meter(
        windowName(agent, window),
        left?.let {
            (if (it == Math.floor(it)) it.toLong().toString() else it.toString()) + "% left"
        } ?: if (detail != null) "Remaining unknown" else null,
        left?.let { (it / 100).toFloat() },
        if (low) LocalWhalesharkColors.current[ColorTokens.highlightIcon] else color,
        low,
        if (detail != null) reset?.let { "Resets ${detail.dated(it)}" } ?: "Reset time unknown"
        else reset?.let { "Resets in " + timeLeft(it - now) },
    )
}

@Composable
internal fun Track(share: Float, color: Color) {
    Box(
        Modifier.fillMaxWidth()
            .height(8.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape)
    ) {
        Box(Modifier.fillMaxWidth(share).fillMaxHeight().background(color, CircleShape))
    }
}
