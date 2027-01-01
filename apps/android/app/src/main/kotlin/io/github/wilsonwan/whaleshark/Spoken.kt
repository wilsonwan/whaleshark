package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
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

private class Change(val start: Int, val end: Int, val text: String, val alias: Boolean = false)

private fun AnnotatedString.changes(conversation: Boolean): List<Change> {
    val targets = getStringAnnotations(TARGET, 0, length).map { Change(it.start, it.end, "") }
    val links =
        getStringAnnotations("address", 0, length)
            .filter { webAddress.containsMatchIn(text.substring(it.start, it.end)) }
            .map { Change(it.start, it.end, if (conversation) "" else LINK, alias = true) }
    val code =
        spanStyles
            .filter { !conversation && it.item.fontFamily == FontFamily.Monospace }
            .map {
                Change(it.start, it.end, text.substring(it.start, it.end).blank(codeMarks))
            }
    return (targets + links + code).sortedBy { it.start }
}

private fun String.blank(pattern: Regex) = replace(pattern) { " ".repeat(it.value.length) }

/** Zero-based paragraph and UTF-16 offset in its cleaned speech. */
internal data class ReadingStart(val part: Int, val offset: Int)

private const val SPOKEN_PART = "spoken-part"
internal const val SPOKEN_WORD = "spoken-word"
private val word = Regex("""[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}\p{N}]+)*""")
private val renderedWord = Regex(webAddress.pattern + "|" + word.pattern, RegexOption.IGNORE_CASE)

internal fun selectedStart(texts: List<AnnotatedString>): ReadingStart? {
    for (text in texts) {
        if (text.isEmpty()) continue
        val range = text.getStringAnnotations(SPOKEN_WORD, 0, text.length).firstOrNull() ?: continue
        val (part, start) = range.item.split(':')
        return ReadingStart(part.toInt(), start.toInt())
    }
    return null
}

internal fun AnnotatedString.markReading(part: Int?, color: Color): AnnotatedString {
    if (
        part == null ||
            getStringAnnotations(SPOKEN_PART, 0, length).firstOrNull()?.item != part.toString()
    )
        return this
    return buildAnnotatedString {
        append(this@markReading)
        addStyle(SpanStyle(background = color), 0, length)
    }
}

private class Passage(
    private val original: AnnotatedString,
    source: String,
    changes: List<Change>,
    mapped: Boolean,
) {
    private val starts = if (mapped) IntArray(source.length + changes.size * LINK.length) else null
    private val ends = starts?.let { IntArray(it.size) }
    val raw = buildString {
        fun put(value: String, start: Int, end: Int, alias: Boolean = false) {
            if (starts != null && ends != null) {
                for (i in value.indices) {
                    starts[length + i] = if (alias) start else start + i
                    ends[length + i] = if (alias) end else start + i + 1
                }
            }
            append(value)
        }
        var at = 0
        for (change in changes) {
            if (change.start < at) continue
            put(source.substring(at, change.start), at, change.start)
            put(change.text, change.start, change.end, change.alias)
            at = change.end
        }
        put(source.substring(at), at, source.length)
    }

    fun annotated(part: Int, speech: String, offset: Int = 0): AnnotatedString {
        if (starts == null || ends == null || speech.isEmpty()) return original
        return buildAnnotatedString {
            append(original)
            addStringAnnotation(SPOKEN_PART, part.toString(), 0, length)
            var spoken = word.find(speech)
            for (match in renderedWord.findAll(raw)) {
                val current = spoken ?: break
                val start = offset + current.range.first
                val from = starts[match.range.first]
                val to = ends[match.range.last]
                if (to <= length) addStringAnnotation(SPOKEN_WORD, "$part:$start", from, to)
                val next = current.next()
                spoken = if (webAddress.matches(match.value)) next?.next() else next
            }
        }
    }
}

/** Word annotations retain the speech position when a selection clips the rendered range. */
internal class SpokenAnswer(
    blocks: List<MarkdownBlock>,
    private val skipCode: Boolean,
    private val conversation: Boolean = false,
    private val mapped: Boolean = true,
) {
    val parts = mutableListOf<String>()
    val rendered = walk(blocks)

    private fun prose(text: AnnotatedString) =
        Passage(text, text.text, text.changes(conversation), mapped)

    private fun paragraph(passage: Passage): AnnotatedString {
        val speech =
            if (conversation) passage.raw.replace(webAddress, "").replace(spaces, " ").trim()
            else sentence(passage.raw)
        val index = parts.size
        if (speech.isNotEmpty()) parts += speech
        return passage.annotated(index, speech)
    }

    private fun row(cells: List<AnnotatedString>): List<AnnotatedString> {
        val speech = StringBuilder()
        val rendered = cells.map {
            val cell = prose(it)
            val value = plainWords(cell.raw)
            if (value.isNotEmpty() && speech.isNotEmpty()) speech.append(", ")
            val offset = speech.length
            speech.append(value)
            cell.annotated(parts.size, value, offset)
        }
        if (speech.isNotEmpty()) parts += sentence(speech.toString())
        return rendered
    }

    private fun walk(blocks: List<MarkdownBlock>): List<MarkdownBlock> = blocks.map { block ->
        when (block) {
            is MarkdownBlock.Prose -> block.copy(text = paragraph(prose(block.text)))
            is MarkdownBlock.Indented -> block.copy(body = walk(block.body))
            is MarkdownBlock.Table ->
                if (conversation) block else block.copy(rows = block.rows.map(::row))
            is MarkdownBlock.Code ->
                if (skipCode) block
                else
                    block.copy(
                        words =
                            paragraph(
                                Passage(
                                    block.words,
                                    block.text.blank(blockMarks),
                                    emptyList(),
                                    mapped,
                                )
                            )
                    )
            is MarkdownBlock.Picture ->
                if (block.alt == block.address) block
                else
                    block.copy(
                        text = paragraph(Passage(block.text, block.alt, emptyList(), mapped))
                    )
            MarkdownBlock.Rule -> block
        }
    }
}

/** The same paragraphs as in the rendered answer, without selection annotations. */
internal fun spokenParts(
    blocks: List<MarkdownBlock>,
    skipCode: Boolean,
    conversation: Boolean = false,
): List<String> = SpokenAnswer(blocks, skipCode, conversation, mapped = false).parts
