package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

@Composable
internal fun SuggestionList(input: MessageInput) {
    val shown = input.suggestions ?: return
    Column(
        Modifier.fillMaxWidth().testTag("suggestions").semantics {
            paneTitle = shown.title
            isTraversalGroup = true
        }
    ) {
        Text(
            shown.title,
            Modifier.semantics {
                heading()
                liveRegion = LiveRegionMode.Polite
            },
            style = MaterialTheme.typography.titleSmall,
        )
        if (shown.loading)
            LinearProgressIndicator(Modifier.fillMaxWidth().testTag("suggestions-loading"))
        shown.message?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        if (shown.rows.isNotEmpty())
            key(shown) {
                val scroll = rememberLazyListState()
                LaunchedEffect(shown.active) { scroll.scrollToItem(shown.active) }
                LazyColumn(Modifier.fillMaxWidth().heightIn(max = 192.dp), state = scroll) {
                    itemsIndexed(shown.rows) { index, row ->
                        Column(
                            Modifier.fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("suggestion-$index")
                                .focusProperties { canFocus = false }
                                .selectable(selected = index == shown.active, role = Role.Button) {
                                    input.pick(shown, row)
                                }
                                .padding(8.dp)
                        ) {
                            Revealed(row.label)
                            row.hint?.let { Revealed(it) }
                            row.description?.let { Revealed(it) }
                        }
                    }
                }
            }
        if (shown.incomplete) Text("Not every file was searched.")
    }
}
