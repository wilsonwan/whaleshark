package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.text.TextLayoutResult

private const val FADE_TIME = 180L

private class Arrival(val start: Int, val end: Int, val at: Long)

/** The parts of a growing text that still fade in. [shown] characters stand there already. */
internal class Arrivals(var shown: Int?) {
    private var parts by mutableStateOf(emptyList<Arrival>())
    private var now by mutableLongStateOf(0)
    var layout by mutableStateOf<TextLayoutResult?>(null)

    val fading
        get() = parts.isNotEmpty()

    /** Runs until all of the text up to [length] is there in full. */
    suspend fun follow(length: Int) {
        val from = shown
        if (from == null || !ValueAnimator.areAnimatorsEnabled()) {
            shown = length
            parts = emptyList()
            return
        }
        withFrameMillis { now = it }
        if (from < length) parts = parts + Arrival(from, length, now)
        shown = length
        while (fading) {
            withFrameMillis { now = it }
            parts = parts.filter { now - it.at < FADE_TIME }
        }
    }

    fun parts(length: Int): List<Triple<Int, Int, Float>> = buildList {
        for (part in parts) if (part.start < length) {
            val alpha = ((now - part.at).toFloat() / FADE_TIME).coerceIn(0f, 1f)
            add(Triple(part.start, minOf(part.end, length), alpha))
        }
        val waiting = shown
        if (waiting != null && waiting < length && ValueAnimator.areAnimatorsEnabled())
            add(Triple(waiting, length, 0f))
    }
}

/** Fades in the characters that a text of [length] gained. It redraws and measures nothing. */
@Composable
internal fun Modifier.fadesIn(arrivals: Arrivals, length: Int): Modifier {
    LaunchedEffect(arrivals, length) { arrivals.follow(length) }
    return drawWithContent {
        val layout = arrivals.layout
        val parts = layout?.let { arrivals.parts(it.layoutInput.text.length) }.orEmpty()
        if (layout == null || parts.isEmpty()) return@drawWithContent drawContent()
        val paths = parts.map { (start, end, alpha) -> layout.getPathForRange(start, end) to alpha }
        val hidden = Path().apply { for ((path) in paths) addPath(path) }
        clipPath(hidden, ClipOp.Difference) { this@drawWithContent.drawContent() }
        for ((path, alpha) in paths) clipPath(path) {
            drawIntoCanvas {
                it.saveLayer(path.getBounds(), Paint().apply { this.alpha = alpha })
                this@drawWithContent.drawContent()
                it.restore()
            }
        }
    }
}
