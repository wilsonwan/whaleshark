package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.SESSION_SEARCH
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun ArchivePane(
    source: HomeSource,
    view: HomeView,
    across: SessionsAcross,
    several: Boolean,
    selected: String?,
    choose: @Composable () -> Unit,
    menu: MutableState<RowMenu?>,
    open: (String) -> Unit,
) {
    val machine = source.sessions ?: return
    val directory = source.directory
    val name = source.name
    val archives = machine.archives
    val state = archives.list
    val connection = source.connected
    val archived =
        archives
            .rows(directory)
            .map { HomeRow(source.id, it) }
            .filter { across.ownerOf(it.at) == null }
    val query = archives.query?.trim()
    val rows =
        if (query == null || SESSION_SEARCH !in connection?.features.orEmpty()) archived
        else searchResults(emptyList(), archived.map { it.match(query, true) ?: it })
    val now = System.currentTimeMillis()
    val selection = view.selection
    val selecting = selection.selecting
    LaunchedEffect(state, rows, archives.more, archives.paused, archives.failure) {
        snapshotFlow { state.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } }
            .collect { keys ->
                archives.viewport(keys)
                if (archives.more && !archives.paused && rows.takeLast(5).any { it.row.id in keys })
                    archives.older()
            }
    }
    var searching by rememberSaveable { mutableStateOf(archives.text.isNotEmpty()) }
    Page(
        "Archived sessions",
        if (selecting) selection::close else archives::close,
        actions =
            if (selecting) emptyList()
            else
                listOf(
                    selection.headerAction(),
                    HeaderAction(LineIcons.search, "Search archived sessions", "archive-search") {
                        searching = true
                    },
                ),
        search =
            if (searching && !selecting)
                HeaderSearch(
                    archives.text,
                    "Search archived sessions",
                    "archive-query",
                    archives::edit,
                    chips = { selection.SearchAction() },
                ) {
                    archives.edit("")
                    searching = false
                }
            else null,
        bottom =
            if (selecting)
                ({
                    SessionSelectionBar(
                        selection,
                        rows,
                        mapOf(source.id to source),
                        now,
                        view.scope,
                    )
                })
            else null,
    ) {
        if (!selecting) choose()
        RowFailure(machine.rowActions)
        machine.rowActions.fileNotice?.let { notice ->
            Row(Modifier.padding(start = 16.dp)) {
                SelectionContainer(Modifier.weight(1f)) {
                    Text(notice)
                }
                IconAction(LineIcons.x, "Dismiss", "dismiss-kept") {
                    machine.rowActions.fileNotice = null
                }
            }
        }
        if (connection == null)
            Text("Not connected to $name.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        LazyColumn(
            state = state,
            contentPadding = PaddingValues(vertical = 12.dp),
            modifier = Modifier.testTag("archived-list").endsAboveUndo(),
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
            items(rows, key = { it.row.id }) { hit ->
                SessionItem(
                    hit.row,
                    source,
                    now,
                    selected == hit.row.id,
                    several,
                    menu,
                    reason = hit.reason,
                    fromArchive = true,
                    selection = selection,
                    open = open,
                )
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
