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
            SuggestionKind.ACTION -> LineIcons.zap
            SuggestionKind.SESSION -> LineIcons.messageSquare
            SuggestionKind.SIDE -> LineIcons.paperclip
            SuggestionKind.PROJECT,
            SuggestionKind.FOLDER -> LineIcons.folder
            SuggestionKind.MODEL -> LineIcons.bot
            SuggestionKind.PULL -> LineIcons.gitPullRequest
            SuggestionKind.SKILL -> LineIcons.wandSparkles
            SuggestionKind.PROMPT -> LineIcons.bookBookmark
            SuggestionKind.COMMAND -> LineIcons.squareSlash
            SuggestionKind.THREAD -> LineIcons.messageSquare
            SuggestionKind.FILE -> LineIcons.file
        }

private val Suggestion.kindName
    get() =
        when (kind) {
            SuggestionKind.SIDE -> "Attach side chat"
            SuggestionKind.PROJECT -> "Project folder"
            SuggestionKind.PULL -> "Pull request"
            SuggestionKind.SESSION ->
                if (conversation?.attach == true) "Attach session" else "Session"
            else -> kind.name.lowercase().replaceFirstChar { it.uppercase() }
        }

/** What a word starting with /, : or @ can become, as the upper part of the message box. */
@Composable
internal fun SuggestionList(input: MessageInput, most: Dp) {
    val shown = input.suggestions?.takeUnless { it.isEmpty } ?: return
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().heightIn(max = most).testTag("suggestions").semantics {
            paneTitle = shown.title
            isTraversalGroup = true
        }
    ) {
        if (shown.rows.isEmpty()) {
            val waits = if (shown.loading) Modifier.testTag("suggestions-loading") else Modifier
            if (shown.loading || !shown.incomplete && shown.warning == null)
                Note(shown.message ?: "Loading…", waits)
            if (shown.loading || shown.failure != null) {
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
                    Modifier.fillMaxWidth().weight(1f, fill = false),
                    state = scroll,
                    contentPadding = PaddingValues(vertical = 4.dp),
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
        if (shown.rows.isNotEmpty()) {
            shown.failure?.let {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Note(it) }
                    TextButton(
                        onClick = { input.retry(shown) },
                        modifier = Modifier.focusProperties { canFocus = false },
                    ) {
                        Text("Retry")
                    }
                }
            }
            if (shown.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        shown.warning?.let { Note(it) }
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
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        val quiet = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(row.kind.icon, null, Modifier.size(20.dp), quiet)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(row.kindName, color = quiet, style = MaterialTheme.typography.labelSmall)
                Revealed(row.label, if (row.kind == SuggestionKind.PULL) 3 else 1)
            }
            row.about?.let {
                CompositionLocalProvider(LocalContentColor provides quiet) {
                    ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                        if (row.kind == SuggestionKind.PROJECT || row.kind == SuggestionKind.FOLDER)
                            Revealed(it)
                        else Revealed(it, 2)
                    }
                }
            }
        }
    }
