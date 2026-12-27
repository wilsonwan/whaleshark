package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.QuoteLink
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** How the words of an [Excerpt] are drawn in the box and written in the message. */
internal enum class ExcerptKind(val icon: ImageVector, val write: (Excerpt) -> String) {
    QUOTE(LineIcons.quote, { it.text.lines().joinToString("\n") { line -> "> $line" } }),
    CITED(
        LineIcons.quote,
        { "From ${it.source.lines().joinToString(" ")}:\n\n${QUOTE.write(it)}" },
    ),
    /** Comments on lines, which name their places themselves. */
    COMMENTS(LineIcons.messageSquare, { it.text }),
    TERMINAL(LineIcons.squareTerminal, { "From ${it.source}:\n\n${fenced(it.text)}" }),
}

/** In a fence that nothing in [text] can close. */
private fun fenced(text: String): String {
    val longest = Regex("`+").findAll(text).maxOfOrNull { it.value.length } ?: 0
    val fence = "`".repeat(maxOf(longest, 2) + 1)
    return "$fence\n$text\n$fence"
}

internal data class AnswerPlace(val item: String, val seq: Long)

/**
 * Words from elsewhere in the app that wait in a message box and go out with the message. The
 * [source] is where they are from, as a person would say it.
 */
internal data class Excerpt(
    val kind: ExcerptKind,
    val source: String,
    val text: String,
    val place: AnswerPlace? = null,
)

internal fun List<Excerpt>.distinctExcerpts() = distinctBy { Triple(it.kind, it.source, it.text) }

internal fun String.pickedCommand(command: String?) = command?.takeIf {
    it.startsWith('/') && takeWhile { c -> !c.space() } == it
}

internal fun List<Excerpt>.quoteLinks(command: String? = null) =
    buildList<QuoteLink> {
        var start = if (command == null) 0 else command.length + 2
        for (excerpt in this@quoteLinks) {
            val words = excerpt.kind.write(excerpt)
            if (words.isEmpty()) continue
            val end = start + words.length
            val place = excerpt.place
            if (place != null && excerpt.kind == ExcerptKind.QUOTE)
                add(QuoteLink(place.item, place.seq, start, end))
            if (size == 64) break
            start = end + 2
        }
    }

internal fun List<Excerpt>.with(text: String, command: String? = null): String {
    if (isEmpty()) return text
    val rest = if (command == null) text else text.drop(command.length).removePrefix(" ")
    return (listOfNotNull(command) + map { it.kind.write(it) } + rest)
        .filter { it.isNotEmpty() }
        .joinToString("\n\n")
}

@Composable
internal fun ExcerptChip(excerpt: Excerpt, index: Int, enabled: Boolean, remove: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(shape = MaterialTheme.shapes.large, color = colors.surfaceContainerHighest) {
        Row(
            Modifier.padding(start = 12.dp),
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                excerpt.kind.icon,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = colors.onSurfaceVariant,
            )
            val words =
                remember(excerpt) {
                    revealHidden(
                        (if (excerpt.kind == ExcerptKind.CITED)
                                "${excerpt.source} · ${excerpt.text}"
                            else excerpt.text)
                            .oneLine()
                    )
                }
            Text(
                words,
                Modifier.widthIn(max = 200.dp).testTag("excerpt-$index").semantics {
                    contentDescription = "From ${excerpt.source}: ${words.text}"
                },
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.labelLarge,
            )
            IconAction(
                LineIcons.x,
                "Remove these words",
                "remove-excerpt-$index",
                enabled = enabled,
                onClick = remove,
            )
        }
    }
}
