package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

@Composable
internal fun ConversationDiff(edit: Tool.Edit, named: Boolean = false) {
    var full by rememberSaveable { mutableStateOf(false) }
    var left = 200
    var more = false
    for (change in edit.changes) {
        if (left == 0 && change.hunks.orEmpty().any { it.lines.isNotEmpty() }) {
            more = true
            break
        }
        if (!named || change.change != ChangeKind.MODIFIED || change.binary) FileHeading(change)
        for (hunk in change.hunks.orEmpty()) {
            val count = minOf(left, hunk.lines.size)
            Column(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                ProvideTextStyle(
                    if (named) MaterialTheme.typography.bodySmall else LocalTextStyle.current
                ) {
                    repeat(count) { DiffText(hunk.lines[it], beyondText = true) }
                }
            }
            left -= count
            if (count < hunk.lines.size) {
                more = true
                break
            }
        }
        Omitted(change)
        if (more) break
    }
    MoreFiles(edit)
    if (more) Action("Show the whole diff", "show-diff") { full = true }
    if (full) {
        CoverConversation()
        Dialog({ full = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(Modifier.fillMaxSize()) {
                Column(Modifier.safeDrawingPadding()) {
                    Header("Diff", { full = false })
                    Box(Modifier.fillMaxSize().horizontalScroll(rememberScrollState())) {
                        LazyColumn(Modifier.testTag("full-diff")) {
                            for (change in edit.changes) {
                                item { FileHeading(change) }
                                for (hunk in change.hunks.orEmpty()) items(hunk.lines) {
                                    DiffText(it)
                                }
                                item { Omitted(change) }
                            }
                            item { MoreFiles(edit) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FileHeading(change: FileChange) {
    Revealed(
        "${change.change.name.lowercase().replaceFirstChar(Char::uppercase)} ${change.subject}"
    )
    if (change.binary) Text("Binary file")
}

@Composable
private fun Omitted(change: FileChange) {
    if (change.linesOmitted > 0) Text("${change.linesOmitted} lines not shown")
}

@Composable
private fun MoreFiles(edit: Tool.Edit) {
    if (edit.changesOmitted > 0) Text("${edit.changesOmitted} more files not shown")
}

@Composable
internal fun DiffText(
    line: DiffLine,
    modifier: Modifier = Modifier,
    coordinates: String = "",
    inset: Dp = 0.dp,
    beyondText: Boolean = false,
) {
    val colors = LocalWhalesharkColors.current
    val (prefix, word, background, foreground) =
        when (line.kind) {
            LineKind.ADDED -> LineStyle("+", "added", ColorTokens.diffAddBg, ColorTokens.diffAddFg)
            LineKind.REMOVED ->
                LineStyle("-", "removed", ColorTokens.diffDelBg, ColorTokens.diffDelFg)
            LineKind.CONTEXT ->
                LineStyle(" ", "unchanged", ColorTokens.bgFill, ColorTokens.textPrimary)
        }
    val pieces =
        remember(line, coordinates) {
            lineChunks(coordinates + prefix + line.text).map(::revealHidden)
        }
    val spoken =
        remember(pieces) {
            "$word " +
                pieces
                    .joinToString("") { it.text }
                    .let { if (coordinates.isEmpty()) it.drop(1) else it }
        }
    Row(
        modifier
            .then(
                if (beyondText) Modifier.backgroundBeyond(colors[background])
                else Modifier.background(colors[background])
            )
            .padding(horizontal = inset)
            .semantics(mergeDescendants = true) { contentDescription = spoken }
    ) {
        for (piece in pieces) Text(
            piece,
            color = colors[foreground],
            style = codeStyle(LocalTextStyle.current),
            softWrap = false,
            inlineContent = marks,
        )
    }
}

private const val FAR = 1_000_000f

/** Colours the whole row of the scrolling place it is in, which cuts off what is outside of it. */
private fun Modifier.backgroundBeyond(color: Color) = drawBehind {
    drawRect(color, Offset(-FAR, 0f), Size(2 * FAR, size.height))
}

private data class LineStyle(
    val prefix: String,
    val word: String,
    val background: ColorToken,
    val foreground: ColorToken,
)
