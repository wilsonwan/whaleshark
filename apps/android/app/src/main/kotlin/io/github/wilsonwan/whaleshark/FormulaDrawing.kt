package io.github.wilsonwan.whaleshark

import android.graphics.Canvas as NativeCanvas
import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.em
import kotlin.math.ceil

private class FormulaInk(val canvas: NativeCanvas, val paint: Paint, val em: Float) : MathInk {
    override fun glyph(text: String, x: Float, y: Float, size: Float) {
        paint.textSize = em * size
        canvas.drawText(text, x * em, y * em, paint)
    }

    override fun line(x: Float, y: Float, endX: Float, endY: Float, size: Float) {
        paint.strokeWidth = maxOf(1f, em * size * .055f)
        canvas.drawLine(x * em, y * em, endX * em, endY * em, paint)
    }
}

internal fun AnnotatedString.withFormulaPictures(keys: Set<String>): AnnotatedString {
    if (keys.isEmpty()) return this
    val original = this
    return buildAnnotatedString {
        var at = 0
        for (range in original.getStringAnnotations(FORMULA, 0, original.length)) {
            val source = range.item
            val start = range.start
            val end = range.end
            if (source !in keys || end - start != source.length) continue
            if (at < start) append(original.subSequence(at, start))
            // Android's text layout cannot fit one inline placeholder across a hard line break.
            appendInlineContent(source, source.replace('\n', ' ').replace('\r', ' '))
            for (tag in listOf(FORMULA, ANSWER_PART, TABLE_SOURCE, TABLE_CELLS)) {
                for (part in original.getStringAnnotations(tag, start, end)) {
                    addStringAnnotation(
                        tag,
                        part.item,
                        maxOf(part.start, start),
                        minOf(part.end, end),
                    )
                }
            }
            at = end
        }
        if (at < original.length) append(original.subSequence(at, original.length))
    }
}

internal fun AnnotatedString.withFormulaLineEnds(layout: TextLayoutResult): AnnotatedString {
    // Android's StaticLayout can reuse a tall placeholder's metrics for the rest of a
    // text run. End the run at the soft wrap without changing the font size or the text.
    val runs =
        layout.layoutInput.placeholders.mapNotNull { range ->
            val end = layout.getLineEnd(layout.getLineForOffset(range.start))
            if (end <= range.end || end >= length || text[end - 1] == '\n') null
            else range.end to end
        }
    if (runs.isEmpty()) return this
    return buildAnnotatedString {
        append(this@withFormulaLineEnds)
        for ((start, end) in runs.distinctBy { it.second }) {
            addStyle(SpanStyle(fontSize = 1.em), start, end)
        }
    }
}

@Composable
internal fun formulaContent(
    value: AnnotatedString,
    room: Dp,
    color: Color,
): Map<String, InlineTextContent> {
    val density = LocalDensity.current
    val fontSize = conversationText.fontSize
    return remember(value, room, color, density, fontSize) {
        val em = with(density) { fontSize.toPx() }
        val available = with(density) { (room.toPx() - 1f) / em }
        val paint =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                typeface = Typeface.SERIF
                this.color = color.toArgb()
            }
        buildMap {
            for (range in value.getStringAnnotations(FORMULA, 0, value.length)) {
                val source = range.item
                if (
                    !available.isFinite() ||
                        available <= 0f ||
                        range.end - range.start != source.length
                )
                    continue
                val box =
                    formulaLayout(source) { text, size ->
                        paint.textSize = em * size
                        paint.measureText(text) / em
                    } ?: continue
                val width = box.width + .16f
                val height = box.above + box.below + .1f
                val space = if (source.displayMath()) available else minOf(width, available)
                val placeholder = Placeholder(space.em, height.em, PlaceholderVerticalAlign.Center)
                put(
                    source,
                    InlineTextContent(placeholder) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Box(
                                Modifier.testTag("formula").horizontalScroll(rememberScrollState())
                            ) {
                                Canvas(
                                    Modifier.width(with(density) { ceil(width * em).toDp() })
                                        .height(with(density) { ceil(height * em).toDp() })
                                ) {
                                    drawIntoCanvas {
                                        val drawing = FormulaInk(it.nativeCanvas, paint, em)
                                        box.draw(drawing, .08f, box.above + .05f)
                                    }
                                }
                            }
                        }
                    },
                )
            }
        }
    }
}
