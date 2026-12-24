package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.TerminalText
import io.github.wilsonwan.whaleshark.sessions.SessionResult

/** The lines from one to the other, whichever was chosen first, without empty ones around them. */
internal fun List<String>.between(one: Int, other: Int) =
    subList(minOf(one, other), maxOf(one, other) + 1)
        .map { it.trimEnd() }
        .dropWhile { it.isEmpty() }
        .dropLastWhile { it.isEmpty() }
        .joinToString("\n")

/**
 * What the terminal had printed when this opened, standing still, so that the first and the last
 * line can be tapped. [awayFrom] names the computer while there is no connection to it.
 */
@Composable
internal fun TerminalLines(
    read: suspend () -> SessionResult<TerminalText>,
    awayFrom: String?,
    back: () -> Unit,
    chosen: (String) -> Unit,
) {
    var text by remember { mutableStateOf<TerminalText?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var first by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(awayFrom, attempt) {
        if (text != null || awayFrom != null) return@LaunchedEffect
        problem = null
        when (val reply = read()) {
            is SessionResult.Success -> text = reply.value
            is SessionResult.Failure -> problem = reply.message
        }
    }
    val printed = text?.takeIf { all -> all.lines.any { it.isNotBlank() } }
    val leave = { if (first == null) back() else first = null }
    BackHandler(onBack = leave)
    Page(
        "Ask about lines",
        leave,
        Modifier.testTag("terminal-lines"),
        detail = {
            if (printed != null)
                Said(if (first == null) "Tap the first line" else "Now tap the last line")
        },
    ) {
        when {
            printed != null ->
                Lines(printed, first) { index ->
                    val from = first
                    if (from == null) first = index else chosen(printed.lines.between(from, index))
                }
            text != null -> Told("There are no lines to show.")
            awayFrom != null -> Told("Not connected to ${awayFrom.marked()}.")
            problem != null ->
                SlimLine(
                    problem.orEmpty().marked(),
                    "Try again",
                    "terminal-lines-again",
                    announced = true,
                ) {
                    attempt++
                }
            else -> Told("Loading…")
        }
    }
}

@Composable
private fun Said(text: String) =
    Text(
        text,
        Modifier.testTag("terminal-lines-step").semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
private fun Told(text: String) =
    Caption(
        text,
        Modifier.padding(16.dp).testTag("terminal-lines-note").semantics {
            liveRegion = LiveRegionMode.Polite
        },
    )

@Composable
private fun Lines(printed: TerminalText, first: Int?, tapped: (Int) -> Unit) {
    val above = if (printed.cut) 1 else 0
    val place =
        rememberLazyListState(
            initialFirstVisibleItemIndex = above + printed.lines.indexOfLast { it.isNotBlank() }
        )
    LazyColumn(Modifier.fillMaxSize(), place) {
        if (printed.cut)
            item {
                Caption(
                    "Only the newest lines are here.",
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                        .testTag("terminal-lines-cut"),
                )
            }
        itemsIndexed(printed.lines) { index, line ->
            Text(
                remember(line) { line.marked() },
                Modifier.fillMaxWidth()
                    .background(
                        if (index == first) MaterialTheme.colorScheme.primaryContainer
                        else Color.Transparent
                    )
                    .clickable(onClickLabel = if (first == null) "Start here" else "End here") {
                        tapped(index)
                    }
                    .testTag("terminal-line-$index")
                    .semantics { selected = index == first }
                    .heightIn(min = 30.dp)
                    .wrapContentHeight()
                    .padding(horizontal = 16.dp, vertical = 3.dp),
                style = codeStyle(),
            )
        }
    }
}
