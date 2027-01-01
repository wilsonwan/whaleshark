package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextDecoration
import java.net.URI
import kotlinx.coroutines.*
import org.intellij.markdown.MarkdownElementTypes as Block
import org.intellij.markdown.MarkdownTokenTypes as Token
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes as Gfm
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.flavours.gfm.GFMTokenTypes as GfmToken
import org.intellij.markdown.parser.LinkMap
import org.intellij.markdown.parser.MarkdownParser

internal sealed interface MarkdownBlock {
    data class Prose(val text: AnnotatedString, val heading: Boolean = false) : MarkdownBlock

    data class Code(val language: String?, val words: AnnotatedString) : MarkdownBlock {
        constructor(language: String?, text: String) : this(language, AnnotatedString(text))

        val text
            get() = words.text
    }

    data class Table(val rows: List<List<AnnotatedString>>) : MarkdownBlock

    data class Indented(val marker: String, val body: List<MarkdownBlock>) : MarkdownBlock {
        val isQuote
            get() = marker == QUOTED
    }

    data object Rule : MarkdownBlock

    /**
     * A picture on the computer, by its [address] and by where in the source it stands. The [text]
     * is for where it cannot be shown.
     */
    data class Picture(
        val address: String,
        val at: Int,
        val name: String,
        val alt: String,
        val text: AnnotatedString,
    ) : MarkdownBlock
}

internal data class MarkdownSource(
    val id: String,
    val revisions: List<Pair<String, Long>>,
    val text: String,
    val streaming: Boolean,
    val reveal: Boolean = false,
    /** Where the part of each of the [revisions] ends in the [text], when there are several. */
    val ends: List<Int> = emptyList(),
) {
    /** The item whose text holds the character at [offset]. */
    fun itemAt(offset: Int): String = revisions.getOrNull(ends.count { it <= offset })?.first ?: id

    val plain = if (streaming || reveal || ends.isNotEmpty()) null else plainParagraphs(text)
}

private const val MAX_PLAIN_PARAGRAPHS = 8

private fun plainParagraphs(text: String): List<MarkdownBlock>? {
    if (text.length !in 1..1024) return null
    val paragraphs = text.split("\n\n", limit = MAX_PLAIN_PARAGRAPHS + 1)
    if (paragraphs.size > MAX_PLAIN_PARAGRAPHS) return null
    return paragraphs.map { paragraph ->
        if (
            paragraph.firstOrNull()?.isLetter() != true ||
                paragraph.endsWith(' ') ||
                paragraph.any { !it.isLetterOrDigit() && it !in " .,!?:;'’()-" } ||
                namedWords(paragraph).isNotEmpty()
        )
            return null
        MarkdownBlock.Prose(AnnotatedString(paragraph))
    }
}

internal class MarkdownCache(
    private val parse: (suspend (String) -> List<MarkdownBlock>)? = null,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val worker: CoroutineDispatcher = Dispatchers.Default,
    private val pictures: Boolean = false,
) {
    private class Entry(
        val revisions: List<Pair<String, Long>>,
        val at: Long,
        val blocks: List<MarkdownBlock>,
    )

    private val entries = LinkedHashMap<String, Entry>(200, 0.75f, true)

    fun cached(source: MarkdownSource): List<MarkdownBlock>? =
        entries[source.id]?.takeIf { it.revisions == source.revisions }?.blocks

    suspend fun read(source: MarkdownSource): List<MarkdownBlock> {
        cached(source)?.let {
            return it
        }
        val previous = entries[source.id]
        if (source.streaming && previous != null) delay(previous.at + 250 - now())
        val start = now()
        val blocks =
            withContext(worker) {
                try {
                    parse?.invoke(source.text) ?: parseMarkdown(source.text, pictures, source)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    listOf(MarkdownBlock.Prose(AnnotatedString(source.text)))
                } catch (_: StackOverflowError) {
                    listOf(MarkdownBlock.Prose(AnnotatedString(source.text)))
                }
            }
        entries[source.id] = Entry(source.revisions, start, blocks)
        if (entries.size > 200) entries.remove(entries.keys.first())
        return blocks
    }
}

/** The pictures in the blocks, in their order. */
internal fun List<MarkdownBlock>.pictures(): List<MarkdownBlock.Picture> = flatMap {
    when (it) {
        is MarkdownBlock.Picture -> listOf(it)
        is MarkdownBlock.Indented -> it.body.pictures()
        else -> emptyList()
    }
}

/** With [pictures], an image that names a file of the computer is a block of its own. */
internal suspend fun parseMarkdown(
    source: String,
    pictures: Boolean = false,
    answer: MarkdownSource? = null,
    guide: URI? = null,
): List<MarkdownBlock> {
    val context = currentCoroutineContext()
    val parser =
        MarkdownParser(GFMFlavourDescriptor(), cancellationToken = { context.ensureActive() })
    val whole = if (answer?.streaming == true) source.withWholeLink() else null
    fun parse(text: String): List<MarkdownBlock>? {
        val original = parser.buildMarkdownTreeFromString(text as CharSequence)
        if (text != source && !original.endsWithLink(text.length)) return null
        val math =
            if (guide == null) text.formulas(original, answer?.streaming == true)
            else FormulaRanges(text)
        val root =
            if (math.masked == text) original
            else parser.buildMarkdownTreeFromString(math.masked as CharSequence)
        return MarkdownReader(
                text,
                LinkMap.buildLinkMap(root, text),
                pictures,
                answer,
                guide,
                math.ranges,
                arrived = source.length,
            )
            .blocks(root)
    }
    return (whole?.let { parse(it) } ?: parse(source).orEmpty()).ifEmpty {
        listOf(MarkdownBlock.Prose(AnnotatedString(source)))
    }
}

private fun ASTNode.endsWithLink(end: Int): Boolean =
    endOffset == end && (type == Block.INLINE_LINK || children.any { it.endsWithLink(end) })

/** Marks where a link or picture leads, in a text that spells it out after its caption. */
internal const val TARGET = "target"

/** Marks the caption of a link to a file on the computer. */
internal const val FILE = "file"
internal const val CAPTION = "caption"
internal const val CAPTION_FILE = "caption-file"

/** Marks what stands as code among words. */
internal const val CODE = "code"
internal const val ANSWER_PART = "answer-part"
internal const val TABLE_SOURCE = "table-source"
internal const val TABLE_CELLS = "table-cells"

/** The marker of what an answer quotes, where the others are of entries of a list. */
internal const val QUOTED = "│"
private const val MAX_INDENT_LEVELS = 8

private class MarkdownReader(
    private val source: String,
    private val references: LinkMap,
    private val pictures: Boolean,
    private val answer: MarkdownSource?,
    private val guide: URI?,
    private val formulas: List<IntRange>,
    /** How much of the [source] was written. The rest only closes a link. */
    private val arrived: Int = source.length,
) {
    private val ASTNode.raw
        get() = source.substring(startOffset, endOffset)

    private fun ASTNode.child(type: org.intellij.markdown.IElementType) = children.firstOrNull {
        it.type == type
    }

    fun blocks(parent: ASTNode, depth: Int = 0): List<MarkdownBlock> = buildList {
        for (node in parent.children) {
            if (
                depth == MAX_INDENT_LEVELS &&
                    (node.type == Block.LIST_ITEM || node.type == Block.BLOCK_QUOTE)
            ) {
                add(MarkdownBlock.Prose(AnnotatedString(node.raw)))
                continue
            }
            when (node.type) {
                Token.EOL,
                Token.WHITE_SPACE,
                Token.LIST_NUMBER,
                Token.LIST_BULLET,
                Token.BLOCK_QUOTE,
                GfmToken.CHECK_BOX,
                Block.LINK_DEFINITION -> Unit
                Block.ORDERED_LIST,
                Block.UNORDERED_LIST -> addAll(blocks(node, depth))
                Block.LIST_ITEM -> {
                    val box = node.child(GfmToken.CHECK_BOX)
                    val marker =
                        when {
                            box == null -> node.child(Token.LIST_NUMBER)?.raw?.trim() ?: "•"
                            box.raw.contains("x", ignoreCase = true) -> "☑"
                            else -> "☐"
                        }
                    add(MarkdownBlock.Indented(marker, blocks(node, depth + 1)))
                }
                Block.BLOCK_QUOTE -> add(MarkdownBlock.Indented(QUOTED, blocks(node, depth + 1)))
                Token.HORIZONTAL_RULE -> add(MarkdownBlock.Rule)
                Block.CODE_BLOCK -> add(MarkdownBlock.Code(null, code(node)))
                Block.CODE_FENCE -> {
                    val language = node.child(Token.FENCE_LANG)?.raw?.trim()?.substringBefore(' ')
                    add(
                        MarkdownBlock.Code(
                            language,
                            code(node).let { words ->
                                val start = if (words.startsWith("\n")) 1 else 0
                                val end =
                                    if (words.endsWith("\n")) words.length - 1 else words.length
                                words.subSequence(start, maxOf(start, end))
                            },
                        )
                    )
                }
                Gfm.TABLE -> {
                    val table = node.raw
                    val rows =
                        node.children
                            .filter { it.type == Gfm.HEADER || it.type == Gfm.ROW }
                            .map { row ->
                                row.children
                                    .filter { it.type == GfmToken.CELL }
                                    .map { inline(it).trimmed() }
                            }
                    val cells = tabSeparated(rows)
                    add(
                        MarkdownBlock.Table(
                            rows.map { row ->
                                row.map { value ->
                                    buildAnnotatedString {
                                        append(value)
                                        addStringAnnotation(TABLE_SOURCE, table, 0, length)
                                        addStringAnnotation(TABLE_CELLS, cells, 0, length)
                                    }
                                }
                            }
                        )
                    )
                }
                Block.PARAGRAPH -> addAll(paragraph(node))
                else -> {
                    val heading = node.child(Token.ATX_CONTENT) ?: node.child(Token.SETEXT_CONTENT)
                    if (heading != null) add(MarkdownBlock.Prose(inline(heading).trimmed(), true))
                    else add(MarkdownBlock.Prose(AnnotatedString(node.raw)))
                }
            }
        }
    }

    private fun paragraph(node: ASTNode): List<MarkdownBlock> {
        val found =
            if (!pictures) emptyMap()
            else
                node.children
                    .filter { it.type == Block.IMAGE }
                    .mapNotNull { image -> picture(image)?.let { image to it } }
                    .toMap()
        if (found.isEmpty()) return listOf(MarkdownBlock.Prose(inline(node)))
        return buildList {
            var between = mutableListOf<ASTNode>()
            fun close() {
                val text = inline(between).trimmed()
                if (text.isNotEmpty()) add(MarkdownBlock.Prose(text))
                between = mutableListOf()
            }
            for (part in node.children) {
                val picture = found[part]
                if (picture == null) between += part
                else {
                    close()
                    add(picture)
                }
            }
            close()
        }
    }

    private fun picture(image: ASTNode): MarkdownBlock.Picture? {
        val link = image.children.lastOrNull() ?: return null
        val address = destination(link) ?: return null
        val path = picturePath(address) ?: return null
        val alt = title(link)?.let { inline(it.children.drop(1).dropLast(1)).text }.orEmpty()
        return MarkdownBlock.Picture(
            address,
            image.startOffset,
            path.substringAfterLast('/'),
            alt,
            inline(listOf(image)),
        )
    }

    private fun AnnotatedString.trimmed(): AnnotatedString {
        val first = text.indexOfFirst { !it.isWhitespace() }
        return if (first == -1) AnnotatedString("")
        else subSequence(first, text.indexOfLast { !it.isWhitespace() } + 1)
    }

    private fun code(node: ASTNode) = buildAnnotatedString {
        for (part in node.children) {
            when (part.type) {
                Token.CODE_FENCE_CONTENT,
                Token.EOL -> words(part.startOffset, part.endOffset)
                Token.CODE_LINE -> {
                    val indent =
                        when {
                            part.raw.startsWith('\t') -> 1
                            part.raw.startsWith("    ") -> 4
                            else -> 0
                        }
                    words(part.startOffset + indent, part.endOffset)
                }
            }
        }
    }

    private fun inline(node: ASTNode) = inline(node.children)

    private fun inline(parts: List<ASTNode>) = buildAnnotatedString {
        parts.forEach { draw(it) }
    }
        .withNames()

    private fun title(link: ASTNode) = link.child(Block.LINK_TEXT) ?: link.child(Block.LINK_LABEL)

    private fun destination(link: ASTNode): String? {
        val label = link.child(Block.LINK_LABEL)
        val definition = label?.let { references.getLinkInfo(it.raw)?.node } ?: link
        return definition.child(Block.LINK_DESTINATION)?.raw?.removeSurrounding("<", ">")
    }

    private fun AnnotatedString.Builder.words(from: Int, until: Int) {
        var at = from
        if (formulas.isNotEmpty()) {
            val index = formulas.binarySearchBy(from) { it.first }
            var i = if (index < 0) -index - 1 else index
            while (i < formulas.size && formulas[i].last < until) {
                val range = formulas[i++]
                rawWords(at, range.first)
                val start = length
                val value = buildAnnotatedString {
                    source.formulaLines(range) { first, end -> rawWords(first, end) }
                }
                append(value)
                addStringAnnotation(FORMULA, value.text, start, length)
                at = range.last + 1
            }
        }
        rawWords(at, until)
    }

    private fun AnnotatedString.Builder.rawWords(from: Int, until: Int) {
        val before = length
        append(source.substring(from, until))
        if (answer == null || answer.ends.isEmpty()) return
        var at = from
        while (at < until) {
            val end = minOf(until, answer.ends.firstOrNull { it > at } ?: until)
            addStringAnnotation(
                ANSWER_PART,
                answer.itemAt(at),
                before + at - from,
                before + end - from,
            )
            at = end
        }
    }

    private fun startsLine(node: ASTNode) =
        source.substring(source.lastIndexOf('\n', node.startOffset - 1) + 1, node.startOffset).all {
            it in " >"
        }

    private fun AnnotatedString.Builder.draw(node: ASTNode) {
        fun contents() = node.children.forEach { draw(it) }
        when (node.type) {
            Block.STRONG -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { contents() }
            Block.EMPH -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { contents() }
            Gfm.STRIKETHROUGH ->
                withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { contents() }
            Block.CODE_SPAN ->
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) {
                    val start = length
                    words(node.children.first().endOffset, node.children.last().startOffset)
                    addStringAnnotation(CODE, "", start, length)
                }
            Block.IMAGE -> node.children.lastOrNull()?.let { link(it, true) }
            Block.INLINE_LINK,
            Block.FULL_REFERENCE_LINK,
            Block.SHORT_REFERENCE_LINK -> link(node, false)
            Block.AUTOLINK,
            GfmToken.GFM_AUTOLINK -> {
                val text = node.raw.removeSurrounding("<", ">")
                address(text) { append(text) }
            }
            Token.EOL ->
                if (guide != null && !source.startsWith("  ", node.startOffset - 2)) append(" ")
                else words(node.startOffset, node.endOffset)
            Token.WHITE_SPACE ->
                if (guide == null || !startsLine(node)) words(node.startOffset, node.endOffset)
            Token.BLOCK_QUOTE,
            Token.HARD_LINE_BREAK -> Unit
            Token.EMPH,
            GfmToken.TILDE ->
                if (node.parent?.type !in listOf(Block.EMPH, Block.STRONG, Gfm.STRIKETHROUGH))
                    append(node.raw)
            else -> words(node.startOffset, node.endOffset)
        }
    }

    private fun AnnotatedString.Builder.link(node: ASTNode, image: Boolean) {
        val title = title(node)
        val url =
            destination(node)?.let { guide?.resolve(it)?.toString() ?: it }
                ?: if (node.type == Block.INLINE_LINK) "" else null
        if (title == null || url == null) {
            append(node.raw)
            return
        }
        fun caption() {
            for (part in title.children.drop(1).dropLast(1)) draw(part)
        }
        val thread = if (image) null else threadIn(url)
        if (thread != null) {
            val start = length
            threadTitle(title)
            if (length > start && node.endOffset <= arrived)
                addStringAnnotation(THREAD, thread, start, length)
            return
        }
        if (image || !url.isWebAddress()) {
            val from = length
            caption()
            val media = isMediaName(url)
            val tag =
                when {
                    (image && !media) || filePlace(url) == null -> CAPTION
                    generateSequence(node.parent) { it.parent }
                        .any { it.type == Block.LINK_TEXT || it.type == Block.LINK_LABEL } ->
                        CAPTION_FILE
                    else -> FILE
                }
            if (length == from && media && tag != CAPTION) {
                append(url)
                addStringAnnotation(tag, url, from, length)
                return
            }
            val start = length
            if (start > from) addStringAnnotation(tag, url, from, start)
            if (url.isEmpty() || inline(title.children.drop(1).dropLast(1)).text == url) return
            append(" ")
            address(url) { append(url) }
            addStringAnnotation(TARGET, "", start, length)
        } else address(url) { caption() }
    }

    /** The words of a link to a thread, without the backslashes before its brackets. */
    private fun AnnotatedString.Builder.threadTitle(title: ASTNode) {
        var at = title.startOffset + 1
        fun plain(until: Int) {
            val escapes =
                escapedInTitle.findAll(source.substring(at, until)).map { at + it.range.first }
            for (escape in escapes.toList()) {
                words(at, escape)
                at = escape + 1
            }
            words(at, until)
            at = until
        }
        for (part in title.children.filter { it.children.isNotEmpty() }) {
            plain(part.startOffset)
            draw(part)
            at = part.endOffset
        }
        plain(title.endOffset - 1)
    }

    private fun AnnotatedString.Builder.address(url: String, text: () -> Unit) {
        val start = length
        text()
        if (url.isWebAddress() && length > start) addStringAnnotation("address", url, start, length)
    }
}

private val escapedInTitle = Regex("""\\[\\\[\]]""")
internal val threadLink =
    Regex(
        """\[((?:\\.|[^\[\]\\]|\[(?:\\.|[^\[\]\\])*\])+)\]\(thread:([^()\s]*)\)""",
        RegexOption.DOT_MATCHES_ALL,
    )

/** A text for a place that shows no Markdown: each link to a thread is only its title. */
internal fun String.withThreadTitles() =
    replace(threadLink) { link ->
        escapedInTitle.replace(link.groupValues[1]) { it.value.drop(1) }
    }

private val webScheme = Regex("^[hH][tT][tT][pP][sS]?://")

internal fun String.isWebAddress() = webScheme.containsMatchIn(this)
