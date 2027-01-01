package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.ui.semantics.Role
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
internal fun fenced(text: String): String {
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
    /** What the person says about the words, for the kinds that can have it. */
    val comment: String? = null,
) {
    val canHaveComment
        get() = kind == ExcerptKind.QUOTE || kind == ExcerptKind.CITED

    fun withComment(words: String): Excerpt {
        val said = words.lines().joinToString("\n").trim()
        return copy(comment = said.takeIf { it.isNotEmpty() && canHaveComment })
    }

    fun sameWords(other: Excerpt) =
        kind == other.kind && source == other.source && text == other.text
}

/** Each excerpt once. The same words stay twice where their comments differ. */
internal fun List<Excerpt>.distinctExcerpts(): List<Excerpt> {
    val joined = mutableListOf<Excerpt>()
    for (excerpt in this) {
        val same = joined.filter { it.sameWords(excerpt) }
        if (same.any { excerpt.comment == null || it.comment == excerpt.comment }) continue
        val bare = joined.indexOfFirst { it.sameWords(excerpt) && it.comment == null }
        if (bare < 0) joined += excerpt
        else joined[bare] = excerpt.copy(place = joined[bare].place ?: excerpt.place)
    }
    return joined
}

/** What names a message with nothing in its box: the first comment and its words, or the words. */
internal fun List<Excerpt>.name(): String? {
    val named = firstOrNull { it.comment != null } ?: firstOrNull() ?: return null
    return listOfNotNull(named.comment, named.text.trim()).joinToString(" · ")
}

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
            start = end + 2 + (excerpt.comment?.let { it.length + 2 } ?: 0)
        }
    }

internal fun List<Excerpt>.with(text: String, command: String? = null): String {
    if (isEmpty()) return text
    val rest = if (command == null) text else text.drop(command.length).removePrefix(" ")
    return (listOfNotNull(command) +
            flatMap { listOfNotNull(it.kind.write(it), it.comment) } +
            rest)
        .filter { it.isNotEmpty() }
        .joinToString("\n\n")
}

@Composable
internal fun ExcerptChip(
    excerpt: Excerpt,
    index: Int,
    enabled: Boolean,
    open: () -> Unit,
    remove: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val words =
        remember(excerpt) {
            val before =
                excerpt.comment ?: excerpt.source.takeIf { excerpt.kind == ExcerptKind.CITED }
            revealHidden(listOfNotNull(before, excerpt.text).joinToString(" · ").oneLine())
        }
    val spoken =
        remember(excerpt) {
            val from = "From ${excerpt.source}: ${excerpt.text}"
            revealHidden((excerpt.comment?.let { "Comment: $it. $from" } ?: from).oneLine()).text
        }
    Surface(shape = MaterialTheme.shapes.large, color = colors.surfaceContainerHighest) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.clickable(
                        onClickLabel = "Show these words",
                        role = Role.Button,
                        onClick = open,
                    )
                    .testTag("excerpt-$index")
                    .semantics { contentDescription = spoken }
                    .heightIn(min = touchTarget)
                    .padding(start = 12.dp, end = 10.dp),
                Arrangement.spacedBy(10.dp),
                Alignment.CenterVertically,
            ) {
                Icon(
                    excerpt.kind.icon,
                    contentDescription = null,
                    Modifier.size(20.dp),
                    tint = colors.onSurfaceVariant,
                )
                Text(
                    words,
                    Modifier.widthIn(max = 200.dp),
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.labelLarge,
                )
            }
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
