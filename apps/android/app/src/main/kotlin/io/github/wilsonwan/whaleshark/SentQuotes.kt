package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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

/** A sent message, with the quotes it begins with apart from what the person wrote. */
internal data class SentText(val quotes: List<String>, val text: String)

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

private const val QUOTE_LINES = 3

@Composable
internal fun SentQuote(quote: String, index: Int, expanded: Boolean, overflows: () -> Unit) {
    val line = MaterialTheme.colorScheme.outline
    val fromRight = LocalLayoutDirection.current == LayoutDirection.Rtl
    Text(
        quote,
        Modifier.padding(bottom = 8.dp)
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
