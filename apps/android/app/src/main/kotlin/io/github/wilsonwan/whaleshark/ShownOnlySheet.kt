package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Opens the sheet of filters. Null while there is nothing to choose and no filter to take away. */
@Composable
internal fun filtersAction(
    sources: List<HomeSource>,
    filter: HomeFilter,
    open: () -> Unit,
): HeaderAction? {
    val on = filter.active
    if (!on && sources.size < 2 && folderChoices(sources, filter).size < 2) return null
    return HeaderAction(
        LineIcons.funnel,
        if (on) "Filters on" else "Filters",
        "session-filters",
        active = on,
        onClick = open,
    )
}

/** Limits the list of sessions to one computer, one folder, or both. */
@Composable
internal fun ShownOnlySheet(
    sources: List<HomeSource>,
    filter: HomeFilter,
    dismiss: () -> Unit,
    change: (HomeFilter) -> Unit,
) {
    val chosen = filter.project
    val everywhere = chosen?.onEvery(folderChoices(sources, HomeFilter()))
    val folders = folderChoices(sources, filter)
    val names = folders.groupingBy { it.name }.eachCount()
    val unlisted = chosen?.takeIf { folders.none(it::holds) }
    fun choose(next: HomeFilter, already: Boolean) {
        dismiss()
        if (!already) change(next)
    }
    Sheet("Show only", dismiss) {
        LazyColumn(
            Modifier.weight(1f, fill = false),
            contentPadding = PaddingValues(bottom = 8.dp),
        ) {
            if (sources.size > 1) {
                item { SectionHeading("Computer", side = 16.dp) }
                item {
                    val already = filter.connection == null
                    Option("All computers", "show-all-computers", already) {
                        choose(HomeFilter(null, everywhere), already)
                    }
                }
                items(sources, { "computer/${it.id}" }) { source ->
                    val already = filter.connection == source.id
                    Option(source.name, "show-computer-${source.id}", already) {
                        val folder = everywhere?.takeIf { source.id in it.places }
                        choose(HomeFilter(source.id, folder), already)
                    }
                }
            }
            if (folders.isNotEmpty() || unlisted != null) {
                item { SectionHeading("Folder", side = 16.dp) }
                item {
                    Option("All folders", "show-all-folders", chosen == null) {
                        choose(filter.copy(project = null), chosen == null)
                    }
                }
                if (unlisted != null)
                    item {
                        Option(unlisted.name, "show-folder-${unlisted.id}", true, choose = dismiss)
                    }
                items(folders, { "folder/${it.id}" }) { folder ->
                    val already = chosen?.holds(folder) == true
                    val path = folder.places.first().project.data.path
                    Option(
                        folder.name,
                        "show-folder-${folder.id}",
                        already,
                        detail =
                            listOfNotNull(
                                    folder.computers(sources).takeIf { sources.size > 1 },
                                    path.takeIf { names.getValue(folder.name) > 1 },
                                )
                                .filter { it.isNotEmpty() }
                                .joinToString(" · ")
                                .ifEmpty { null },
                    ) {
                        choose(filter.copy(project = ProjectFilter(folder)), already)
                    }
                }
            }
        }
    }
}

internal fun ProjectFilter.holds(folder: JoinedProject) =
    folder.id == id || folder.places.any { places[it.machine] == it.project.id }

/** With its place on every computer, where the filter knows only those it is limited to. */
private fun ProjectFilter.onEvery(folders: List<JoinedProject>) =
    copy(
        places =
            folders.filter(::holds).map { ProjectFilter(it).places }.fold(places) { a, b -> a + b }
    )
