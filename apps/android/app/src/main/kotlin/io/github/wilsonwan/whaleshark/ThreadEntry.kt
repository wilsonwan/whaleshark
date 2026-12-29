package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import io.github.wilsonwan.whaleshark.protocol.ThreadMention

private const val AFTER_BOLD = ":.\u2013\u2014-"

private fun AnnotatedString.threadLinks() = getStringAnnotations(THREAD, 0, length)

/** The threads that an entry links to. The entries of a list inside it are not part of it. */
private fun List<MarkdownBlock>.threads(): List<String> = flatMap { block ->
    when (block) {
        is MarkdownBlock.Prose -> block.text.threadLinks().map { it.item }
        is MarkdownBlock.Table ->
            block.rows.flatten().flatMap { cell ->
                cell.threadLinks().map { it.item }
            }
        is MarkdownBlock.Indented -> if (block.isQuote) block.body.threads() else emptyList()
        else -> emptyList()
    }
}

/** Whether a link to a thread comes first. Bold words may stand before it, such as "Done:". */
private fun AnnotatedString.startsWithThread(): Boolean {
    val link = threadLinks().minByOrNull { it.start } ?: return false
    val (bold, styled) = spanStyles.partition { it.item.fontWeight == FontWeight.Bold }
    val around = bold.filter { link.start in it.start until it.end }.minOfOrNull { it.start }
    var isAfterBold = false
    for (at in 0 until link.start) {
        if (text[at].isWhitespace()) continue
        if (around != null && at >= around) return false
        if (bold.any { at in it.start until it.end }) isAfterBold = true
        else if (
            !isAfterBold || text[at] !in AFTER_BOLD || styled.any { at in it.start until it.end }
        )
            return false
    }
    return true
}

/** The thread that this entry of a list is about, if it is about exactly one. */
internal fun MarkdownBlock.Indented.thread(): String? {
    val first = body.firstOrNull() as? MarkdownBlock.Prose
    if (isQuote || first == null || first.heading || !first.text.startsWithThread()) return null
    return body.threads().distinct().singleOrNull()
}

/** Whether the words belong to an entry about a thread that is resolved. */
internal val LocalStruck = compositionLocalOf { false }

/**
 * Strikes the words of [content] through while the thread that the [entry] is about is resolved.
 */
@Composable
internal fun ThreadEntry(entry: MarkdownBlock.Indented, content: @Composable () -> Unit) {
    val threads = LocalChatThreads.current
    if (threads == null || entry.isQuote) return content()
    val about = remember(entry) { entry.thread() }
    val struck by
        remember(threads, about) {
            val face = about?.let { threads.face(ThreadMention(it, null, "")) }
            derivedStateOf { face?.value?.state == ThreadState.RESOLVED }
        }
    CompositionLocalProvider(LocalStruck provides struck, content = content)
}
