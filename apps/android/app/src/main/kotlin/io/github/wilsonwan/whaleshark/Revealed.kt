package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val hiddenCharacters =
    listOf('\u061c') +
        ('\u200b'..'\u200f') +
        ('\u202a'..'\u202e') +
        ('\u2060'..'\u2064') +
        ('\u2066'..'\u2069') +
        '\ufeff'

internal fun hiddenMark(character: Char): String {
    val code = character.code.toString(16).uppercase().padStart(4, '0')
    return "hidden character U+$code"
}

private const val VERBATIM = "verbatim"
private const val HIDDEN_CHARACTER = "hidden-character"

internal fun revealHidden(text: String, verbatim: Boolean = false) = buildAnnotatedString {
    for (character in text) {
        if (character in hiddenCharacters) {
            val start = length
            appendInlineContent("hidden", hiddenMark(character))
            if (verbatim) addStringAnnotation(HIDDEN_CHARACTER, character.toString(), start, length)
        } else append(character)
    }
    if (verbatim) addStringAnnotation(VERBATIM, "", 0, length)
}

/** The selected part of verbatim text, with each inline mark restored to its character. */
internal fun AnnotatedString.verbatim(): String? {
    if (!hasStringAnnotations(VERBATIM, 0, length)) return null
    val hidden = getStringAnnotations(HIDDEN_CHARACTER, 0, length)
    if (hidden.isEmpty()) return text
    return buildString {
        var at = 0
        for (mark in hidden) {
            append(this@verbatim.text, at, mark.start)
            append(mark.item)
            at = mark.end
        }
        append(this@verbatim.text, at, this@verbatim.length)
    }
}

internal val marks =
    mapOf(
        "hidden" to
            InlineTextContent(Placeholder(4.em, 1.em, PlaceholderVerticalAlign.TextCenter)) { name
                ->
                Box(
                    Modifier.fillMaxSize()
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .clearAndSetSemantics { contentDescription = name },
                    contentAlignment = Alignment.Center,
                ) {
                    DisableSelection {
                        Text(
                            name.substringAfterLast(' '),
                            color = LocalWhalesharkColors.current[ColorTokens.textMuted],
                            fontFamily = FontFamily.Monospace,
                            fontSize = 0.8.em,
                            lineHeight = 1.em,
                        )
                    }
                }
            }
    )

@Composable
internal fun Revealed(text: String, maxLines: Int = Int.MAX_VALUE) {
    Text(
        remember(text) { revealHidden(text) },
        inlineContent = marks,
        maxLines = maxLines,
        overflow = if (maxLines == Int.MAX_VALUE) TextOverflow.Clip else TextOverflow.Ellipsis,
    )
}

/** A fact with its name in small text above it. */
@Composable
internal fun Detail(
    name: String,
    text: String,
    open: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (open == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = open)
            )
            .heightIn(min = 56.dp)
            .padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(
            Modifier.weight(1f).padding(vertical = 8.dp).semantics(
                mergeDescendants = open == null
            ) {}
        ) {
            Text(
                name,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelMedium,
            )
            Revealed(text)
        }
        trailing()
    }
}

@Composable
internal fun Folder(path: String) {
    val context = LocalContext.current
    Detail("Path", path) {
        IconAction(LineIcons.copy, "Copy path", "copy-folder") {
            context
                .getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newPlainText("Path", path))
        }
    }
}

internal fun markedText(original: AnnotatedString): AnnotatedString {
    if (original.none { it in hiddenCharacters }) return original
    val offsets = IntArray(original.length + 1)
    original.forEachIndexed { i, c ->
        offsets[i + 1] = offsets[i] + if (c in hiddenCharacters) hiddenMark(c).length else 1
    }
    return buildAnnotatedString {
        append(revealHidden(original.text))
        for (span in original.spanStyles) addStyle(
            span.item,
            offsets[span.start],
            offsets[span.end],
        )
        for (tag in
            listOf(
                "address",
                FILE,
                THREAD,
                ANSWER_PART,
                TABLE_SOURCE,
                TABLE_CELLS,
                FORMULA,
                SPOKEN_WORD,
            )) for (link in
            original.getStringAnnotations(tag, 0, original.length)) addStringAnnotation(
            link.tag,
            link.item,
            offsets[link.start],
            offsets[link.end],
        )
    }
}
