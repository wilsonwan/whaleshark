package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

@Composable
internal fun ArchivePane(
    source: HomeSource,
    several: Boolean,
    selected: String?,
    choose: @Composable () -> Unit,
    open: (String) -> Unit,
) {
    val machine = source.sessions ?: return
    val directory = source.directory
    val name = source.name
    val archives = machine.archives
    val state = archives.list
    val connection = source.connected
    val rows = archives.rows(directory)
    val now = System.currentTimeMillis()
    LaunchedEffect(state, rows, archives.more, archives.paused, archives.failure) {
        snapshotFlow { state.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } }
            .collect { keys ->
                archives.viewport(keys)
                if (archives.more && !archives.paused && rows.takeLast(5).any { it.id in keys })
                    archives.older()
            }
    }
    Page("Archived sessions", archives::close) {
        choose()
        RowFailure(machine.rowActions)
        OutlinedTextField(
            archives.text,
            archives::edit,
            label = { Text("Search archived sessions") },
            singleLine = true,
            modifier =
                Modifier.fillMaxWidth()
                    .padding(start = 16.dp, top = 12.dp, end = 16.dp, bottom = 4.dp)
                    .testTag("archive-query"),
        )
        if (connection == null) Text("Not connected to $name.")
        LazyColumn(state = state, modifier = Modifier.testTag("archived-list")) {
            if (archives.newer)
                item {
                    Action(
                        "Load newer",
                        "newer",
                        enabled = connection != null && !archives.loading,
                        onClick = archives::newer,
                    )
                }
            items(rows, key = { it.id }) { row ->
                SessionItem(row, source, now, selected == row.id, several, open)
            }
            item {
                Column(Modifier.padding(16.dp)) {
                    when {
                        connection == null -> Unit
                        archives.loading -> Text("Loading archived sessions…")
                        archives.failure != null -> {
                            Text(archives.failure.orEmpty())
                            Action("Try again", "retry-archives", onClick = archives::retry)
                        }
                        archives.paused || rows.isEmpty() && archives.more ->
                            Action("Load more", "more-archives", onClick = archives::older)
                        rows.isEmpty() ->
                            Text(
                                if (archives.query == null) "No archived sessions."
                                else "No matches."
                            )
                    }
                }
            }
        }
    }
}
