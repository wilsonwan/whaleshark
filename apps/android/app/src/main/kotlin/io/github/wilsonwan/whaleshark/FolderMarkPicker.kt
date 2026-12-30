package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.MAX_FOLDER_EMOJI_BYTES
import io.github.wilsonwan.whaleshark.protocol.folderMarkColors
import io.github.wilsonwan.whaleshark.protocol.folderSymbolGroups

@Composable
internal fun FolderMarkPicker(
    draft: FolderIconDraft,
    active: IconPart,
    enabled: Boolean,
    valid: Boolean,
) {
    if (active == IconPart.INITIALS) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
            MarkField(draft.initials, false, enabled, valid) { draft.initials = it }
            FolderColors(draft, enabled)
        }
        return
    }

    val emoji = active == IconPart.EMOJI
    val search = rememberTextFieldState()
    val query = search.text.toString().trim()
    val groups =
        remember(query, emoji) {
            if (emoji || query.isEmpty()) folderSymbolGroups
            else {
                val matches = searchMissionPictures(query).map { it.name }.toSet()
                folderSymbolGroups
                    .mapValues { (_, entries) ->
                        entries.filter {
                            it.name in matches || it.name.contains(query, ignoreCase = true)
                        }
                    }
                    .filterValues { it.isNotEmpty() }
            }
        }
    val field =
        @Composable {
            if (emoji) {
                Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    MarkField(draft.emoji, true, enabled, valid) { draft.emoji = it }
                }
            } else SheetSearch(search, "Search symbols", "search-symbols")
        }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val scrollField = remember { maxHeight < 280.dp }
        Column(Modifier.fillMaxSize()) {
            if (!scrollField) field()
            LazyVerticalGrid(
                GridCells.Adaptive(touchTarget),
                Modifier.weight(1f).fillMaxWidth().testTag("mark-catalogue"),
                contentPadding = PaddingValues(bottom = 12.dp),
            ) {
                if (scrollField) item("field", { GridItemSpan(maxLineSpan) }) { field() }
                if (!emoji)
                    item("colors", { GridItemSpan(maxLineSpan) }) {
                        Box(Modifier.padding(horizontal = 16.dp)) { FolderColors(draft, enabled) }
                    }
                if (groups.isEmpty())
                    item("empty", { GridItemSpan(maxLineSpan) }) {
                        Text("No symbols match your search.", Modifier.padding(16.dp))
                    }
                for ((label, entries) in groups) {
                    item(label, { GridItemSpan(maxLineSpan) }) {
                        Text(
                            label,
                            Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp).semantics {
                                heading()
                            },
                            style = MaterialTheme.typography.titleSmall,
                        )
                    }
                    items(entries, { it.name }) { entry ->
                        val picture = folderPictures[entry.name]
                        val selected =
                            if (emoji) draft.emoji == entry.emoji else draft.symbol == entry.name
                        val mark =
                            if (emoji) FolderMark.Emoji(entry.emoji)
                            else FolderMark.Symbol(entry.name, draft.color)
                        val name = picture?.label ?: entry.name
                        FolderOption(
                            if (emoji) "emoji-${entry.name}" else "symbol-${entry.name}",
                            if (emoji) "$name ${entry.emoji}" else name,
                            selected,
                            enabled && (emoji || picture != null),
                            MaterialTheme.colorScheme.primary,
                            { if (emoji) draft.emoji = entry.emoji else draft.symbol = entry.name },
                        ) {
                            ProjectIcon(draft.name, size = 26.dp, mark = mark)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MarkField(
    value: String,
    emoji: Boolean,
    enabled: Boolean,
    valid: Boolean,
    change: (String) -> Unit,
) {
    OutlinedTextField(
        value,
        change,
        Modifier.fillMaxWidth().testTag(if (emoji) "folder-emoji" else "folder-initials"),
        enabled = enabled,
        singleLine = true,
        isError = value.isNotEmpty() && !valid,
        label = { Text(if (emoji) "Emoji" else "Initials") },
        supportingText = {
            Text(
                if (emoji && !valid && value.toByteArray().size > MAX_FOLDER_EMOJI_BYTES)
                    "Choose a single emoji of at most $MAX_FOLDER_EMOJI_BYTES UTF-8 bytes."
                else if (emoji) "Choose or enter a single emoji."
                else "Enter one or two letters or decimal digits."
            )
        },
    )
}

@Composable
private fun FolderColors(draft: FolderIconDraft, enabled: Boolean) {
    FlowRow(Modifier.fillMaxWidth().selectableGroup(), Arrangement.Center) {
        for ((index, color) in folderMarkColors.withIndex()) {
            val ink = color.ink()
            FolderOption(
                "icon-color-$index",
                color.name,
                draft.color == index,
                enabled,
                ink,
                { draft.color = index },
            ) {
                Box(Modifier.size(30.dp).background(ink, CircleShape))
            }
        }
    }
}

@Composable
private fun FolderOption(
    tag: String,
    label: String,
    selected: Boolean,
    enabled: Boolean,
    edge: Color,
    choose: () -> Unit,
    content: @Composable () -> Unit,
) {
    Box(contentAlignment = Alignment.Center) {
        Box(
            Modifier.size(touchTarget)
                .clip(CircleShape)
                .iconOption(selected, enabled, choose)
                .testTag(tag)
                .semantics { contentDescription = label }
                .then(
                    if (selected) Modifier.padding(3.dp).border(2.dp, edge, CircleShape)
                    else Modifier
                ),
            Alignment.Center,
        ) {
            content()
        }
    }
}
