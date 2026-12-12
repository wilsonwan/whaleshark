package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextDecoration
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

    data class Code(val language: String?, val text: String) : MarkdownBlock

    data class Table(val rows: List<List<AnnotatedString>>) : MarkdownBlock

    data class Indented(val marker: String, val body: List<MarkdownBlock>) : MarkdownBlock

    data object Rule : MarkdownBlock
}

internal data class MarkdownSource(
    val id: String,
    val revisions: List<Pair<String, Long>>,
    val text: String,
    val streaming: Boolean,
)

internal class MarkdownCache(
    private val parse: suspend (String) -> List<MarkdownBlock> = ::parseMarkdown,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val worker: CoroutineDispatcher = Dispatchers.Default,
) {
    private class Entry(
        val revisions: List<Pair<String, Long>>,
        val at: Long,
        val blocks: List<MarkdownBlock>,
    )

    private val entries = LinkedHashMap<String, Entry>(200, 0.75f, true)

    suspend fun read(source: MarkdownSource): List<MarkdownBlock> {
        val previous = entries[source.id]
        if (previous?.revisions == source.revisions) return previous.blocks
        if (source.streaming && previous != null) delay(previous.at + 250 - now())
        val start = now()
        val blocks =
            withContext(worker) {
                try {
                    parse(source.text)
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

internal suspend fun parseMarkdown(source: String): List<MarkdownBlock> {
    val context = currentCoroutineContext()
    val parser =
        MarkdownParser(GFMFlavourDescriptor(), cancellationToken = { context.ensureActive() })
    val root = parser.buildMarkdownTreeFromString(source as CharSequence)
    val reader = MarkdownReader(source, LinkMap.buildLinkMap(root, source))
    return reader.blocks(root).ifEmpty { listOf(MarkdownBlock.Prose(AnnotatedString(source))) }
}

private class MarkdownReader(private val source: String, private val references: LinkMap) {
    private val ASTNode.raw
        get() = source.substring(startOffset, endOffset)

    private fun ASTNode.child(type: org.intellij.markdown.IElementType) = children.firstOrNull {
        it.type == type
    }

    fun blocks(parent: ASTNode): List<MarkdownBlock> = buildList {
        for (node in parent.children) {
            when (node.type) {
                Token.EOL,
                Token.WHITE_SPACE,
                Token.LIST_NUMBER,
                Token.LIST_BULLET,
                Token.BLOCK_QUOTE,
                GfmToken.CHECK_BOX,
                Block.LINK_DEFINITION -> Unit
                Block.ORDERED_LIST,
                Block.UNORDERED_LIST -> addAll(blocks(node))
                Block.LIST_ITEM -> {
                    val box = node.child(GfmToken.CHECK_BOX)
                    val marker =
                        when {
                            box == null -> node.child(Token.LIST_NUMBER)?.raw?.trim() ?: "•"
                            box.raw.contains("x", ignoreCase = true) -> "☑"
                            else -> "☐"
                        }
                    add(MarkdownBlock.Indented(marker, blocks(node)))
                }
                Block.BLOCK_QUOTE -> add(MarkdownBlock.Indented("│", blocks(node)))
                Token.HORIZONTAL_RULE -> add(MarkdownBlock.Rule)
                Block.CODE_BLOCK ->
                    add(
                        MarkdownBlock.Code(
                            null,
                            node.raw.lines().joinToString("\n") {
                                it.removePrefix("    ").removePrefix("\t")
                            },
                        )
                    )
                Block.CODE_FENCE -> {
                    val language = node.child(Token.FENCE_LANG)?.raw?.trim()?.substringBefore(' ')
                    val start = node.child(Token.EOL)?.endOffset ?: node.endOffset
                    val end = node.child(Token.CODE_FENCE_END)?.startOffset ?: node.endOffset
                    add(
                        MarkdownBlock.Code(
                            language,
                            source.substring(start, end).removeSuffix("\n"),
                        )
                    )
                }
                Gfm.TABLE ->
                    add(
                        MarkdownBlock.Table(
                            node.children
                                .filter { it.type == Gfm.HEADER || it.type == Gfm.ROW }
                                .map { row ->
                                    row.children
                                        .filter { it.type == GfmToken.CELL }
                                        .map { inline(it) }
                                }
                        )
                    )
                Block.PARAGRAPH -> add(MarkdownBlock.Prose(inline(node)))
                else -> {
                    val heading = node.child(Token.ATX_CONTENT) ?: node.child(Token.SETEXT_CONTENT)
                    if (heading != null) add(MarkdownBlock.Prose(inline(heading), true))
                    else add(MarkdownBlock.Prose(AnnotatedString(node.raw)))
                }
            }
        }
    }

    private fun inline(node: ASTNode) = buildAnnotatedString {
        node.children.forEach { draw(it) }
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
                    append(
                        source.substring(
                            node.children.first().endOffset,
                            node.children.last().startOffset,
                        )
                    )
                }
            Block.IMAGE -> node.children.lastOrNull()?.let { link(it, true) }
            Block.INLINE_LINK,
            Block.FULL_REFERENCE_LINK,
            Block.SHORT_REFERENCE_LINK -> link(node, false)
            Block.AUTOLINK,
            GfmToken.GFM_AUTOLINK -> {
                val text = node.raw.removeSurrounding("<", ">")
                address(if (text.startsWith("www.")) "http://$text" else text) { append(text) }
            }
            Token.BLOCK_QUOTE,
            Token.HARD_LINE_BREAK -> Unit
            Token.EMPH,
            GfmToken.TILDE ->
                if (node.parent?.type !in listOf(Block.EMPH, Block.STRONG, Gfm.STRIKETHROUGH))
                    append(node.raw)
            else -> append(node.raw)
        }
    }

    private fun AnnotatedString.Builder.link(node: ASTNode, image: Boolean) {
        val label = node.child(Block.LINK_LABEL)
        val title = node.child(Block.LINK_TEXT) ?: label
        val url =
            node.child(Block.LINK_DESTINATION)?.raw?.removeSurrounding("<", ">")
                ?: label?.let { references.getLinkInfo(it.raw)?.destination?.toString() }
        if (title == null || url == null) {
            append(node.raw)
            return
        }
        fun caption() {
            for (part in title.children.drop(1).dropLast(1)) draw(part)
        }
        if (image || !url.isWebAddress()) {
            caption()
            append(" ")
            address(url) { append(url) }
        } else address(url) { caption() }
    }

    private fun AnnotatedString.Builder.address(url: String, text: () -> Unit) {
        val start = length
        text()
        if (url.isWebAddress() && length > start) addStringAnnotation("address", url, start, length)
    }
}

internal fun String.isWebAddress() = startsWith("https://", true) || startsWith("http://", true)
