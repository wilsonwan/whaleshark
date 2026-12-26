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
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.delay

/** A sent message, with the quotes it begins with apart from what the person wrote. */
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
        quotes.addAll(prefix.quotes)
        if (prefix.text.isNotEmpty()) before[quotes.size] = prefix.text
        places[quotes.size] = link
        quotes.add(lines.joinToString("\n") { it.removePrefix("> ") })
        after = link.end
    }
    if (after == 0) return sentText()
    val tail = substring(after).removePrefix("\n\n").sentText()
    return SentText(quotes + tail.quotes, tail.text, places, before)
}

internal fun TimelineSnapshot.hasAnswer(link: QuoteLink): Boolean {
    if (older && link.seq < (items.firstOrNull()?.seq ?: 0L)) return true
    val item = items.getOrNull(items.binarySearchBy(link.seq) { it.seq }) ?: return false
    return item.id == link.item && item.content is ItemContent.Agent
}

internal fun String.sentText(): SentText {
    val lines = lines()
    val quotes = mutableListOf<String>()
    var next = 0
    while (next < lines.size) {
        val start = next
        while (next < lines.size && lines[next].startsWith(">")) next++
        if (next == start) break
        quotes +=
            lines.subList(start, next).joinToString("\n") { it.removePrefix(">").removePrefix(" ") }
        while (next < lines.size && lines[next].isBlank()) next++
    }
    if (quotes.isEmpty()) return SentText(emptyList(), this)
    return SentText(quotes, lines.drop(next).joinToString("\n"))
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
                { text: String, part: String? ->
                    val place =
                        nowRow.answerPart(text, part)?.let { id ->
                            val item =
                                if (id == nowRow.item.id) nowRow.item
                                else nowState.items.firstOrNull { it.id == id }
                            item?.let { AnswerPlace(it.id, it.seq) }
                        }
                    nowAsk?.invoke(Excerpt(ExcerptKind.QUOTE, agent, text, place))
                    Unit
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
        LocalAsk provides asking,
        LocalQuoteAction provides going,
        content = content,
    )
}

private const val QUOTE_LINES = 3

@Composable
internal fun SentQuote(
    quote: String,
    index: Int,
    expanded: Boolean,
    go: (() -> Unit)?,
    overflows: () -> Unit,
) {
    val line = MaterialTheme.colorScheme.outline
    val fromRight = LocalLayoutDirection.current == LayoutDirection.Rtl
    Text(
        quote,
        Modifier.padding(bottom = 8.dp)
            .then(
                if (go == null) Modifier
                else Modifier.clickable(onClickLabel = "Go to answer", onClick = go)
            )
            .drawBehind {
                val width = 2.dp.toPx()
                drawRect(
                    line,
                    Offset(if (fromRight) size.width - width else 0f, 0f),
                    Size(width, size.height),
                )
            }
            .padding(start = 12.dp)
            .testTag("sent-quote-$index")
            .semantics { contentDescription = "Quote: $quote" },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = if (expanded) Int.MAX_VALUE else QUOTE_LINES,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
        onTextLayout = { if (it.hasVisualOverflow) overflows() },
    )
}
