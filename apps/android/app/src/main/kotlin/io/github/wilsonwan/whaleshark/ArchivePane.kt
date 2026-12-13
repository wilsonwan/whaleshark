package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot

@Composable
internal fun ArchivePane(
    machine: MachineSessions,
    directory: DirectorySnapshot,
    savedName: String,
    selected: String?,
    open: (String) -> Unit,
) {
    val archives = machine.archives
    val state = archives.list
    val connection = machine.link.state.collectAsState().value as? Connected
    val name = directory.machineName(savedName, connection != null)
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
    Column(Modifier.fillMaxSize()) {
        Header("Archived sessions", archives::close)
        RowFailure(machine.rowActions)
        OutlinedTextField(
            archives.text,
            archives::edit,
            label = { Text("Search archived sessions") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("archive-query"),
        )
        if (connection == null) Text("Not connected to $name.")
        LazyColumn(state = state, modifier = Modifier.testTag("archived-list")) {
            if (archives.newer)
                item {
                    Action(
                        "Load newer",
                        "newer",
                        connection != null && !archives.loading,
                        archives::newer,
                    )
                }
            items(rows, key = { it.id }) { row ->
                SessionItem(
                    row,
                    row.agentName(machine.agents),
                    now,
                    selected == row.id,
                    machine,
                    name,
                    directory.cursor?.epoch,
                    connection,
                    open,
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
