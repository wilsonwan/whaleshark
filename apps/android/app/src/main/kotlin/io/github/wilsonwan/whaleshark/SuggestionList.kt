package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val SuggestionKind.icon
    get() =
        when (this) {
            SuggestionKind.SKILL -> LineIcons.wandSparkles
            SuggestionKind.PROMPT -> LineIcons.bookBookmark
            SuggestionKind.COMMAND -> LineIcons.squareSlash
            SuggestionKind.THREAD -> LineIcons.messageSquare
            SuggestionKind.FILE -> LineIcons.file
        }

/** What a screen reader says before a row that its words alone do not tell from a file. */
private val SuggestionKind.spoken
    get() = if (this == SuggestionKind.THREAD) "Thread" else null

/** What a word starting with /, : or @ can become, as the upper part of the message box. */
@Composable
internal fun SuggestionList(input: MessageInput, most: Dp) {
    val shown = input.suggestions?.takeUnless { it.isEmpty } ?: return
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().testTag("suggestions").semantics {
            paneTitle = shown.title
            isTraversalGroup = true
        }
    ) {
        if (shown.rows.isEmpty()) {
            val waits = if (shown.loading) Modifier.testTag("suggestions-loading") else Modifier
            if (shown.loading || !shown.incomplete) Note(shown.message ?: "Loading…", waits)
            if (shown.title == SKILLS_TITLE && (shown.loading || shown.failure != null)) {
                Row(Modifier.align(Alignment.End).padding(end = 12.dp)) {
                    if (shown.failure != null)
                        TextButton(
                            onClick = { input.retry(shown) },
                            modifier = Modifier.focusProperties { canFocus = false },
                        ) {
                            Text("Retry")
                        }
                    TextButton(
                        onClick = { if (input.suggestions === shown) input.dismiss() },
                        modifier = Modifier.focusProperties { canFocus = false },
                    ) {
                        Text("Dismiss")
                    }
                }
            }
        } else
            key(shown.title) {
                val scroll = rememberLazyListState()
                LaunchedEffect(shown, shown.active) { scroll.scrollToItem(shown.active) }
                LazyColumn(
                    Modifier.fillMaxWidth().heightIn(max = most),
                    state = scroll,
                    contentPadding = PaddingValues(vertical = 8.dp),
                ) {
                    itemsIndexed(shown.rows) { index, row ->
                        val selected = index == shown.active
                        Row(
                            if (selected) Modifier.background(colors.secondaryContainer)
                            else Modifier,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SuggestionRow(
                                row,
                                Modifier.weight(1f)
                                    .testTag("suggestion-$index")
                                    .focusProperties { canFocus = false }
                                    .selectable(selected = selected, role = Role.Button) {
                                        input.pick(shown, row)
                                    },
                            )
                            if (!shown.insertOnly && row.textSkill != null)
                                TextButton(
                                    onClick = { input.pick(shown, row, asText = true) },
                                    modifier =
                                        Modifier.testTag("insert-skill-$index").focusProperties {
                                            canFocus = false
                                        },
                                ) {
                                    Text("Insert as text")
                                }
                        }
                    }
                }
            }
        if (shown.rows.isNotEmpty()) shown.failure?.let { Note(it) }
        if (shown.incomplete) Note("Not every file was searched.")
        HorizontalDivider(color = colors.outlineVariant)
    }
}

@Composable
private fun Note(text: String, modifier: Modifier = Modifier) =
    Text(
        text,
        modifier.padding(horizontal = 20.dp, vertical = 12.dp).semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun SuggestionRow(row: Suggestion, modifier: Modifier) =
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        val quiet = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(row.kind.icon, row.kind.spoken, Modifier.size(20.dp), quiet)
        Column(Modifier.weight(1f)) {
            Revealed(row.label, 1)
            row.about?.let {
                CompositionLocalProvider(LocalContentColor provides quiet) {
                    ProvideTextStyle(MaterialTheme.typography.bodyMedium) { Revealed(it, 1) }
                }
            }
        }
    }
