package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.SpanStyle
import io.github.wilsonwan.whaleshark.protocol.FileChange
import io.github.wilsonwan.whaleshark.protocol.LineKind
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.WhalesharkColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The changed words of each line, by file, hunk and line. */
internal typealias WordsOfFiles = List<List<List<List<Span>>>>

internal fun WordsOfFiles.of(file: Int, hunk: Int, line: Int) =
    getOrNull(file)?.getOrNull(hunk)?.getOrNull(line).orEmpty()

/** Empty until the words are found beside the main thread. */
@Composable
internal fun rememberChangedWords(changes: List<FileChange>): WordsOfFiles {
    var words by remember(changes) { mutableStateOf<WordsOfFiles>(emptyList()) }
    LaunchedEffect(changes) {
        words =
            withContext(Dispatchers.Default) {
                changes.map { file -> file.hunks.orEmpty().map { changedWords(it.lines) } }
            }
    }
    return words
}

/** Styles the changed words of a line that has [before] characters in front of it. */
internal fun List<Span>.mark(
    kind: LineKind,
    colors: WhalesharkColors,
    before: Int = 0,
    add: (SpanStyle, Int, Int) -> Unit,
) {
    val fill = if (kind == LineKind.REMOVED) ColorTokens.diffDelWord else ColorTokens.diffAddWord
    val style = SpanStyle(colors[ColorTokens.textPrimary], background = colors[fill])
    for ((start, end) in this) add(style, before + start, before + end)
}
