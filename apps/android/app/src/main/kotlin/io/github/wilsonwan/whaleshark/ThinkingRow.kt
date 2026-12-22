package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ThinkingLevel
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlin.math.roundToInt

private const val THINKING = "Thinking"
private val sliderWidth = 196.dp
private val narrowestStop = 24.dp
private val sliderGap = 14.dp
private val trackHeight = 11.dp
private val thumbSize = 24.dp
private val thumbGap = 4.dp
private val dotSize = 4.dp
private val defaultMark = Size(2f, 11f)
private const val THUMB_MOVE = 120
private const val BUSY_ALPHA = 0.6f

private fun withDefault(name: String) = "$name · $DEFAULT_MARK"

/** The thinking level of the model that runs, with a slider when there are several to choose. */
@Composable
internal fun ThinkingRow(running: Running, enabled: Boolean, choose: (String) -> Unit) {
    val levels = running.levels
    val default = levels.indexOfFirst { it.id == running.model?.defaultThinkingLevel }
    val index = levels.indexOfFirst { it.id == running.level }
    var held by remember(levels, index) { mutableStateOf<Int?>(null) }
    LaunchedEffect(enabled) { if (enabled) held = null }
    val at = held ?: index
    val gone = at < 0 && running.level != null
    val name = levels.getOrNull(at)?.name?.oneLine() ?: running.levelName ?: SET_BY_AGENT
    val only = levels.singleOrNull()
    val typography = MaterialTheme.typography
    val texts: @Composable (Modifier, Boolean) -> Unit = { modifier, namesDefault ->
        Column(
            modifier.then(if (gone) Modifier.testTag("thinking-gone") else Modifier).semantics(
                mergeDescendants = true
            ) {}
        ) {
            Text(THINKING, style = typography.bodyLarge)
            Text(
                revealHidden(
                    if (namesDefault && at >= 0 && at == default) withDefault(name) else name
                ),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                inlineContent = marks,
                style = typography.bodyMedium,
            )
        }
    }
    Column(
        Modifier.fillMaxWidth()
            .rowFill()
            .heightIn(min = 64.dp)
            .padding(horizontal = rowPadding, vertical = 8.dp),
        Arrangement.Center,
    ) {
        if (levels.size < 2)
            Row(verticalAlignment = Alignment.CenterVertically) {
                texts(Modifier.weight(1f), true)
                if (only != null && gone)
                    ToggleChip(
                        revealHidden(only.name).text,
                        "thinking-only",
                        null,
                        false,
                        enabled = enabled,
                    ) {
                        choose(only.id)
                    }
            }
        else
            BoxWithConstraints {
                val density = LocalDensity.current
                val fit =
                    with(density) {
                        val widest =
                            widest(
                                listOf(
                                    THINKING to typography.bodyLarge,
                                    name to typography.bodyMedium,
                                ) + levels.map { it.name.oneLine() to typography.bodyMedium }
                            )
                        val marked =
                            levels.getOrNull(default)?.let {
                                widest(
                                    listOf(withDefault(it.name.oneLine()) to typography.bodyMedium)
                                )
                            } ?: 0
                        val gap = sliderGap.roundToPx()
                        thinkingFit(
                            room = constraints.maxWidth,
                            full = maxOf(widest, marked) + gap,
                            short = widest + gap,
                            stops = levels.size,
                            wide = sliderWidth.roundToPx(),
                            narrowest = narrowestStop.roundToPx(),
                        )
                    }
                val slider: @Composable (Modifier) -> Unit = { modifier ->
                    LevelSlider(
                        levels,
                        at,
                        default,
                        when {
                            at >= 0 -> revealHidden(name).text
                            gone -> "Not offered"
                            else -> SET_BY_AGENT
                        },
                        enabled,
                        modifier,
                        hold = { held = it },
                    ) {
                        if (it == index) held = null
                        else {
                            held = it
                            choose(levels[it].id)
                        }
                    }
                }
                if (fit.below)
                    Column {
                        texts(Modifier, fit.namesDefault)
                        slider(Modifier.fillMaxWidth())
                    }
                else
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        texts(Modifier.weight(1f), fit.namesDefault)
                        slider(Modifier.width(with(density) { fit.slider.toDp() }))
                    }
            }
    }
}

@Composable
private fun widest(texts: List<Pair<String, TextStyle>>): Int {
    val measurer = rememberTextMeasurer()
    return remember(texts, measurer) {
        texts.maxOf { (text, style) -> measurer.measure(text, style).size.width }
    }
}

/**
 * One equal part for each level, from the least thinking to the most. [hold] follows the finger and
 * [choose] takes the stop where it lets go.
 */
@Composable
private fun LevelSlider(
    levels: List<ThinkingLevel>,
    at: Int,
    default: Int,
    state: String,
    enabled: Boolean,
    modifier: Modifier,
    hold: (Int) -> Unit,
    choose: (Int) -> Unit,
) {
    val last = levels.lastIndex
    val rightToLeft = LocalLayoutDirection.current == LayoutDirection.Rtl
    val haptic = LocalHapticFeedback.current
    var width by remember { mutableIntStateOf(0) }
    var finger by remember { mutableFloatStateOf(0f) }
    var under by remember { mutableIntStateOf(at) }
    val current by rememberUpdatedState(at)
    val pick by rememberUpdatedState(choose)
    fun tick(stop: Int) {
        if (stop != under) haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
        under = stop
    }
    fun follow(x: Float) {
        finger = x
        val stop = stopAt(x, width, levels.size, rightToLeft)
        tick(stop)
        hold(stop)
    }
    fun step(by: Int): Boolean {
        val next = (current + by).coerceIn(0, last)
        if (enabled && next != current) pick(next)
        return true
    }
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    val thumb by animateFloatAsState(at.toFloat(), tween(THUMB_MOVE))
    val colors = MaterialTheme.colorScheme
    val look = LocalLookColors.current
    Canvas(
        modifier
            .height(touchTarget)
            .onSizeChanged { width = it.width }
            .testTag("thinking")
            .semantics {
                contentDescription = THINKING
                stateDescription = state
                progressBarRangeInfo =
                    ProgressBarRangeInfo(
                        at.coerceAtLeast(0).toFloat(),
                        0f..last.toFloat(),
                        last - 1,
                    )
                if (!enabled) disabled()
                else
                    setProgress { target ->
                        val stop = target.roundToInt().coerceIn(0, last)
                        if (stop != at) choose(stop)
                        stop != at
                    }
            }
            .onKeyEvent {
                val forward = if (rightToLeft) Key.DirectionLeft else Key.DirectionRight
                val back = if (rightToLeft) Key.DirectionRight else Key.DirectionLeft
                when {
                    it.type != KeyEventType.KeyDown -> false
                    it.key == forward -> step(1)
                    it.key == back -> step(-1)
                    else -> false
                }
            }
            .focusable(enabled, source)
            .pointerInput(enabled, levels, rightToLeft) {
                if (enabled)
                    detectTapGestures {
                        val stop = stopAt(it.x, width, levels.size, rightToLeft)
                        under = current
                        tick(stop)
                        pick(stop)
                    }
            }
            .draggable(
                rememberDraggableState { follow(finger + it) },
                Orientation.Horizontal,
                enabled,
                onDragStarted = {
                    under = current
                    follow(it.x)
                },
                onDragStopped = { pick(under) },
            )
            .alpha(if (enabled) 1f else BUSY_ALPHA)
    ) {
        val part = size.width / levels.size
        fun x(stop: Float) = (part * (stop + 0.5f)).let { if (rightToLeft) size.width - it else it }
        val track = trackHeight.toPx()
        val round = CornerRadius(track / 2)
        val top = center.y - track / 2
        drawRoundRect(look.quiet, Offset(0f, top), Size(size.width, track), round)
        val knob = thumbSize.toPx() / 2
        if (at >= 0) {
            val end = x(thumb)
            drawRoundRect(
                colors.primary,
                Offset(if (rightToLeft) end else 0f, top),
                Size(if (rightToLeft) size.width - end else end, track),
                round,
            )
        }
        for (stop in levels.indices) {
            val middle = x(stop.toFloat())
            val ink = if (stop < at) colors.onPrimary else colors.onSurfaceVariant
            if (stop == default) {
                val mark = Size(defaultMark.width.dp.toPx(), defaultMark.height.dp.toPx())
                drawRoundRect(
                    ink,
                    Offset(middle - mark.width / 2, center.y - mark.height / 2),
                    mark,
                    CornerRadius(mark.width / 2),
                )
            } else drawCircle(ink, dotSize.toPx() / 2, Offset(middle, center.y))
        }
        if (at >= 0) {
            val middle = Offset(x(thumb), center.y)
            drawCircle(
                if (focused) colors.onSurface else look.group,
                knob + thumbGap.toPx(),
                middle,
            )
            drawCircle(colors.primary, knob, middle)
        }
    }
}
