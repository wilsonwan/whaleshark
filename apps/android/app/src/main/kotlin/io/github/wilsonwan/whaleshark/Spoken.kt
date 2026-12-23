package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily

private val webAddress = Regex("\\b(?:https?://|www\\.)\\S+", RegexOption.IGNORE_CASE)
private val markdownMarks = Regex("[*_`~#|<>\\[\\]{}\\\\^]+")
private val spaces = Regex("\\s+")
private val codeMarks = Regex("[^\\p{L}\\p{N}'\\s]+")
private val blockMarks = Regex("[^\\p{L}\\p{N}'.,\\s]+")
private val ended = Regex("[.!?…:;][\"')\\]]*$")

private const val LINK = "a link"

/** Plain words: no addresses, no Markdown marks, sentence marks kept. */
internal fun plainWords(text: String) =
    text.replace(webAddress, LINK).replace(markdownMarks, " ").replace(spaces, " ").trim()

private fun sentence(text: String): String {
    val words = plainWords(text)
    return if (words.isEmpty() || ended.containsMatchIn(words)) words else "$words."
}

private class Change(val start: Int, val end: Int, val text: String)

private fun AnnotatedString.words(): String {
    val targets = getStringAnnotations(TARGET, 0, length).map { Change(it.start, it.end, "") }
    val links =
        getStringAnnotations("address", 0, length)
            .filter { webAddress.containsMatchIn(text.substring(it.start, it.end)) }
            .map { Change(it.start, it.end, LINK) }
    val code =
        spanStyles
            .filter { it.item.fontFamily == FontFamily.Monospace }
            .map {
                Change(it.start, it.end, text.substring(it.start, it.end).replace(codeMarks, " "))
            }
    val said = StringBuilder()
    var at = 0
    for (change in (targets + links + code).sortedBy { it.start }) {
        if (change.start < at) continue
        said.append(text, at, change.start).append(change.text)
        at = change.end
    }
    return said.append(text, at, length).toString()
}

/**
 * What a reply says as plain sentences, a part for each paragraph, heading, table row and, unless
 * [skipCode], code block, in the order the conversation shows them.
 */
internal fun spokenParts(blocks: List<MarkdownBlock>, skipCode: Boolean): List<String> = buildList {
    for (block in blocks) when (block) {
        is MarkdownBlock.Prose -> add(sentence(block.text.words()))
        is MarkdownBlock.Indented -> addAll(spokenParts(block.body, skipCode))
        is MarkdownBlock.Table ->
            for (row in block.rows) add(
                sentence(
                    row.map { plainWords(it.words()) }.filter { it.isNotEmpty() }.joinToString()
                )
            )
        is MarkdownBlock.Code -> if (!skipCode) add(sentence(block.text.replace(blockMarks, " ")))
        is MarkdownBlock.Picture -> if (block.alt != block.address) add(sentence(block.alt))
        MarkdownBlock.Rule -> Unit
    }
}
    .filter { it.isNotEmpty() }
