package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun ArchivePane(
    source: HomeSource,
    across: SessionsAcross,
    several: Boolean,
    selected: String?,
    choose: @Composable () -> Unit,
    openPlace: (SessionRow, SessionView) -> Unit,
    open: (String) -> Unit,
) {
    val machine = source.sessions ?: return
    val directory = source.directory
    val name = source.name
    val archives = machine.archives
    val state = archives.list
    val connection = source.connected
    val rows =
        archives.rows(directory).filter { across.ownerOf(SessionAt(source.id, it.id)) == null }
    val now = System.currentTimeMillis()
    LaunchedEffect(state, rows, archives.more, archives.paused, archives.failure) {
        snapshotFlow { state.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } }
            .collect { keys ->
                archives.viewport(keys)
                if (archives.more && !archives.paused && rows.takeLast(5).any { it.id in keys })
                    archives.older()
            }
    }
    var searching by rememberSaveable { mutableStateOf(archives.text.isNotEmpty()) }
    Page(
        "Archived sessions",
        archives::close,
        actions =
            listOf(
                HeaderAction(LineIcons.search, "Search archived sessions", "archive-search") {
                    searching = true
                }
            ),
        search =
            if (searching)
                HeaderSearch(
                    archives.text,
                    "Search archived sessions",
                    "archive-query",
                    archives::edit,
                ) {
                    archives.edit("")
                    searching = false
                }
            else null,
    ) {
        choose()
        RowFailure(machine.rowActions)
        if (connection == null)
            Text("Not connected to $name.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        LazyColumn(
            state = state,
            contentPadding = PaddingValues(vertical = 12.dp),
            modifier = Modifier.testTag("archived-list"),
        ) {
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
                SessionItem(row, source, now, selected == row.id, several, openPlace, open = open)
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
                            Quiet(
                                LineIcons.archive,
                                if (archives.query == null) "No archived sessions."
                                else "No matches.",
                            )
                    }
                }
            }
        }
    }
}
