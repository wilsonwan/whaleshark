package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Chooses a folder on the computer, or leaves without one. */
@Composable
internal fun FolderSheet(
    title: String,
    machine: MachineSessions,
    connection: Connected,
    leave: () -> Unit,
    /** Where it begins, or null for the home folder. */
    start: String? = null,
    /** More buttons beside the one that takes the folder. */
    more: @Composable () -> Unit = {},
    choose: (String) -> Unit,
) {
    val directory by machine.link.directory.snapshot.collectAsState()
    val view = remember(machine) { FolderBrowser(machine, start) }
    LaunchedEffect(view, connection, directory.cursor?.epoch) { view.observe() }
    DisposableEffect(view) { onDispose(view::close) }
    val listing = view.listing(connection, directory)
    Sheet(title, leave, tall = true) {
        Column(
            Modifier.padding(horizontal = 16.dp).fillMaxWidth().padding(vertical = 8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            Text(
                listing?.path.orEmpty().marked(),
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.titleMedium,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action(
                    "Use this folder",
                    "place-use",
                    enabled = listing != null,
                    look = Look.FILLED,
                ) {
                    listing?.path?.let(choose)
                }
                more()
                Action("Up", "place-up", enabled = view.parent != null) {
                    view.parent?.let(view::navigate)
                }
                Action("Home", "place-home", enabled = view.home != null || view.error != null) {
                    view.goHome()
                }
            }
            if (view.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            view.error?.let { FailureLine(it.marked(), "place-retry", view::retry) }
        }
        LazyColumn(Modifier.weight(1f).testTag("place-folders")) {
            if (listing?.entries?.isEmpty() == true)
                item {
                    Text(
                        "No folders here. Hidden folders are not shown.",
                        Modifier.rowRoom().padding(vertical = 12.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            itemsIndexed(listing?.entries.orEmpty()) { index, entry ->
                val path = entryPath(listing?.path.orEmpty(), entry.name)
                SheetRow(
                    entry.name,
                    "place-$index",
                    opens(entry.readable && validClientPath(path)) { view.navigate(path) },
                    plain = true,
                    detail = if (entry.readable) null else "No access",
                    icon = { RowEnd(LineIcons.folder) },
                )
            }
        }
    }
}
