package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.NamedThread
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.delay

/**
 * A sent message, with its quotes apart from what the person wrote: the [text] after the last
 * quote, and what stands [before] the others.
 */
internal data class SentText(
    val quotes: List<String>,
    val text: String,
    val links: Map<Int, QuoteLink> = emptyMap(),
    val before: Map<Int, String> = emptyMap(),
)

internal fun String.sentText(links: List<QuoteLink>): SentText {
    if (links.isEmpty()) return sentText()
    val quotes = mutableListOf<String>()
    val places = mutableMapOf<Int, QuoteLink>()
    val before = mutableMapOf<Int, String>()
    var after = 0
    for (link in links) {
        if (link.start < after || link.end <= link.start || link.end > length) continue
        val lines = substring(link.start, link.end).lines()
        if (!lines.all { it.startsWith("> ") }) continue
        val prefix = substring(after, link.start).trim('\n').sentText()
        before.putAll(prefix.before.mapKeys { it.key + quotes.size })
        quotes.addAll(prefix.quotes)
        if (prefix.text.isNotEmpty()) before[quotes.size] = prefix.text
        places[quotes.size] = link
        quotes.add(lines.joinToString("\n") { it.removePrefix("> ") })
        after = link.end
    }
    if (after == 0) return sentText()
    val tail = substring(after).removePrefix("\n\n").sentText()
    before.putAll(tail.before.mapKeys { it.key + quotes.size })
    return SentText(quotes + tail.quotes, tail.text, places, before)
}

internal fun TimelineSnapshot.hasAnswer(link: QuoteLink): Boolean {
    if (older && link.seq < (items.firstOrNull()?.seq ?: 0L)) return true
    val item = items.getOrNull(items.binarySearchBy(link.seq) { it.seq }) ?: return false
    return item.id == link.item && item.content is ItemContent.Agent
}

private val fence = Regex("^ {0,3}(`{3,}(?!.*`)|~{3,})")

/** Quotes at the start need no empty line after them. Later ones stand between empty lines. */
internal fun String.sentText(): SentText {
    val lines = lines()
    val quotes = mutableListOf<String>()
    val before = mutableMapOf<Int, String>()
    var from = 0
    fun quote(until: Int) {
        quotes +=
            lines.subList(from, until).joinToString("\n") { it.removePrefix(">").removePrefix(" ") }
        from = until
        while (from < lines.size && lines[from].isBlank()) from++
    }
    fun quoteEnd(start: Int) =
        (start until lines.size).firstOrNull { !lines[it].startsWith(">") } ?: lines.size
    while (quoteEnd(from) > from) quote(quoteEnd(from))
    var open: String? = null
    var at = from
    while (at < lines.size) {
        val mark = fence.find(lines[at])?.groupValues?.get(1)
        val inside = open
        if (inside != null) {
            if (mark?.startsWith(inside) == true && lines[at].trim() == mark) open = null
            at++
            continue
        }
        open = mark
        val end = quoteEnd(at)
        val alone = lines.getOrNull(end).isNullOrBlank() && (at == from || lines[at - 1].isBlank())
        if (end > at && alone) {
            val text = lines.subList(from, at).joinToString("\n").trim('\n')
            if (text.isNotBlank()) before[quotes.size] = text
            from = at
            quote(end)
            at = from
        } else at = maxOf(end, at + 1)
    }
    if (quotes.isEmpty()) return SentText(emptyList(), this)
    return SentText(quotes, lines.drop(from).joinToString("\n"), before = before)
}

internal val LocalQuoteAction = compositionLocalOf<(QuoteLink) -> (() -> Unit)?> { { null } }

@Composable
internal fun rememberMarkedAnswer(store: TimelineStore) =
    remember(store) { mutableStateOf<String?>(null) }
        .also { mark ->
            LaunchedEffect(mark.value) {
                if (mark.value != null) {
                    delay(2000)
                    mark.value = null
                }
            }
        }

@Composable
internal fun Modifier.answerMark(row: ConversationRow, marked: String?): Modifier =
    if (row.isAnswer && marked != null && row.holds(marked))
        testTag("marked-answer").background(MaterialTheme.colorScheme.surfaceContainerHighest)
    else this

private fun ConversationRow.answerPart(text: String, part: String?): String? {
    if (!isAnswer) return null
    if (part != null) return part
    val source = markdown ?: return null
    if (source.ends.isEmpty()) return item.id
    val offset = source.text.indexOf(text)
    if (offset < 0 || offset != source.text.lastIndexOf(text)) return null
    return source.itemAt(offset)
}

@Composable
internal fun QuoteActions(
    row: ConversationRow,
    agent: String,
    state: TimelineSnapshot,
    source: Connected?,
    ask: ((Excerpt) -> Unit)?,
    box: MessageInput?,
    go: (QuoteLink) -> Unit,
    content: @Composable () -> Unit,
) {
    // A new word changes the conversation. What each message gets stays the same object, so that
    // only the message with the new word is drawn again.
    val nowRow by rememberUpdatedState(row)
    val nowState by rememberUpdatedState(state)
    val nowAsk by rememberUpdatedState(ask)
    val nowGo by rememberUpdatedState(go)
    val asking =
        remember(agent, ask == null) {
            if (ask == null) null
            else
                { text: String, part: String?, comment: String ->
                    val place =
                        nowRow.answerPart(text, part)?.let { id ->
                            val item =
                                if (id == nowRow.item.id) nowRow.item
                                else nowState.items.firstOrNull { it.id == id }
                            item?.let { AnswerPlace(it.id, it.seq) }
                        }
                    val excerpt = Excerpt(ExcerptKind.QUOTE, agent, text, place)
                    nowAsk?.invoke(excerpt.withComment(comment))
                    Unit
                }
        }
    val nowBox by rememberUpdatedState(box)
    val askAbout =
        remember(asking) {
            asking?.let { { text: String, part: String? -> it(text, part, "") } }
        }
    val choosing =
        remember(asking) {
            asking?.let {
                { blocks: List<MarkdownBlock> ->
                    nowBox?.choosing = PartChoice(blocks.answerParts(), it)
                }
            }
        }
    val offered = source != null && QUOTE_PLACES in source.features
    val going =
        remember(offered) {
            val found by derivedStateOf {
                val links = (nowRow.item.content as? ItemContent.User)?.quotes.orEmpty()
                links.filter { offered && it.seq < nowRow.item.seq && nowState.hasAnswer(it) }
            };
            { link: QuoteLink -> if (link in found) ({ nowGo(link) }) else null }
        }
    CompositionLocalProvider(
        LocalAsk provides askAbout,
        LocalQuoteParts provides choosing,
        LocalQuoteAction provides going,
        content = content,
    )
}

private const val QUOTE_LINES = 3

/** The line beside words from elsewhere, and the room between them. */
@Composable
internal fun Modifier.quoteLine(): Modifier {
    val line = MaterialTheme.colorScheme.outline
    val fromRight = LocalLayoutDirection.current == LayoutDirection.Rtl
    return drawBehind {
            val width = 2.dp.toPx()
            drawRect(
                line,
                Offset(if (fromRight) size.width - width else 0f, 0f),
                Size(width, size.height),
            )
        }
        .padding(start = 12.dp)
}

private val sourceLine = Regex("(?:^|\n\n)From .+:$")

/** What stands under a quote is close to it, and apart from the next one. */
private val besideQuote = 4.dp
private val betweenQuotes = 12.dp

/** The quotes of a sent message with what the person wrote before each of them. */
@Composable
internal fun SentQuotes(
    sent: SentText,
    names: List<NamedThread>,
    expanded: Boolean,
    maxLines: Int,
    overflows: () -> Unit,
) =
    sent.quotes.forEachIndexed { index, quote ->
        val before = sent.before[index]
        if (before != null)
            SentWords(
                before,
                names,
                if (index == 0) Modifier else Modifier.padding(top = besideQuote),
                maxLines = maxLines,
                onTextLayout = { if (it.hasVisualOverflow) overflows() },
            )
        val above =
            when {
                before == null -> if (index == 0) 0.dp else betweenQuotes
                sourceLine.containsMatchIn(before) -> besideQuote
                else -> betweenQuotes
            }
        val go = sent.links[index]?.let(LocalQuoteAction.current)
        SentQuote(quote, index, expanded, go, Modifier.padding(top = above), overflows)
    }

/** The room above the words after the last of the [quotes]. */
internal fun Modifier.belowQuotes(quotes: List<String>) =
    if (quotes.isEmpty()) this else padding(top = besideQuote)

@Composable
private fun SentQuote(
    quote: String,
    index: Int,
    expanded: Boolean,
    go: (() -> Unit)?,
    modifier: Modifier,
    overflows: () -> Unit,
) {
    Text(
        quote,
        modifier
            .then(
                if (go == null) Modifier
                else Modifier.clickable(onClickLabel = "Go to answer", onClick = go)
            )
            .quoteLine()
            .testTag("sent-quote-$index")
            .semantics { contentDescription = "Quote: $quote" },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = if (expanded) Int.MAX_VALUE else QUOTE_LINES,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
        onTextLayout = { if (it.hasVisualOverflow) overflows() },
    )
}
