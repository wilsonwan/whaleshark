package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle

/** A part of an answer that can be quoted without marking its words. */
internal class AnswerPart(
    /** What stands before it, from the outside in. An empty one only makes room. */
    val markers: List<String>,
    val block: MarkdownBlock,
    val words: AnnotatedString,
) {
    val text = words.text.trim('\n')

    /** The item that the part came in, when the answer came in several. */
    val item
        get() = words.getStringAnnotations(ANSWER_PART, 0, words.length).firstOrNull()?.item
}

/** Whether there is more than lines between parts and pictures. */
internal fun List<MarkdownBlock>.hasParts(): Boolean = any { block ->
    when (block) {
        is MarkdownBlock.Prose,
        is MarkdownBlock.Code,
        is MarkdownBlock.Table -> true
        is MarkdownBlock.Indented -> block.body.hasParts()
        is MarkdownBlock.Picture,
        MarkdownBlock.Rule -> false
    }
}

/** The parts in their order. An entry of a list ends where the first one below it begins. */
internal fun List<MarkdownBlock>.answerParts(
    markers: List<String> = emptyList()
): List<AnswerPart> =
    flatMap { block ->
            if (block !is MarkdownBlock.Indented)
                listOf(AnswerPart(markers, block, block.words()))
            else if (block.marker == QUOTED) block.body.answerParts(markers + QUOTED)
            else {
                val own = block.body.takeWhile { it !is MarkdownBlock.Indented }
                val words = own.words()
                listOf(AnswerPart(markers + block.marker, MarkdownBlock.Prose(words), words)) +
                    block.body.drop(own.size).answerParts(markers + "")
            }
        }
        .filter { it.text.isNotBlank() }

private fun MarkdownBlock.words(): AnnotatedString =
    when (this) {
        is MarkdownBlock.Prose -> text
        is MarkdownBlock.Code -> words
        is MarkdownBlock.Table -> buildAnnotatedString {
            rows.forEachIndexed { index, cells ->
                if (index > 0) append('\n')
                cells.forEachIndexed { column, cell ->
                    if (column > 0) append(" | ")
                    append(cell)
                }
            }
        }
        is MarkdownBlock.Indented -> body.words()
        is MarkdownBlock.Picture,
        MarkdownBlock.Rule -> AnnotatedString("")
    }

private fun List<MarkdownBlock>.words() = buildAnnotatedString {
    for (block in this@words) {
        val words = block.words()
        if (words.isBlank()) continue
        if (length > 0) append('\n')
        if (block is MarkdownBlock.Code)
            withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(words) }
        else append(words)
    }
}
