package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*

@Composable
internal fun FolderScreen(
    view: FolderBrowser,
    sessions: MachineSessions,
    computer: String,
    connection: Connected?,
    directory: DirectorySnapshot,
    others: List<Machine> = emptyList(),
) {
    val projects = sessions.projects
    if (connection != null) {
        val ways = AddWay.entries.filter { it != AddWay.NEW || NEW_FOLDER in connection.features }
        val way = view.way(connection, directory)
        Segments(
            ways.map { Segment(it.words, it.tag) },
            ways.indexOf(way),
            Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            fit = true,
            stacks = true,
        ) {
            if (!projects.adding) view.choose(ways[it])
        }
        when (way) {
            AddWay.NEW -> return NewFolder(view, projects, connection)
            AddWay.GITHUB ->
                return RepositoryScreen(sessions, view, connection, computer, directory, others)
            AddWay.EXISTING -> Unit
        }
    }
    val listing = view.listing(connection, directory)
    val enabled = connection != null && !projects.adding
    val parent = view.parent
    val home = view.home
    val toBring = sessions.bringing.list
    val alsoOn = others.alsoOn(toBring)
    val sharing = listing != null && view.isRepository(listing.path)
    LazyColumn(
        Modifier.fillMaxWidth().imePadding().testTag("folder-list"),
        contentPadding = PaddingValues(12.dp),
    ) {
        item {
            if (listing != null)
                Text(listing.path.marked(), style = MaterialTheme.typography.titleMedium)
            Row {
                Action("Up", "folder-up", enabled = enabled && parent != null) {
                    parent?.let(view::navigate)
                }
                Action("Home", "folder-home", enabled = enabled && home != null) {
                    home?.let(view::navigate)
                }
            }
            ProjectField(
                view.field,
                "Folder",
                "folder",
                !projects.adding,
                view::edit,
                "Go",
                enabled && view.fieldError == null && view.field.text.isNotEmpty(),
                view.fieldError,
                view::go,
            )
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("show-hidden")
                    .toggleable(
                        view.hidden,
                        enabled,
                        Role.Switch,
                        onValueChange = view::showHidden,
                    ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Switch(view.hidden, null, enabled = enabled)
                Text("Show hidden")
            }
            if (sharing) AlsoOn(others, toBring, enabled = enabled)
            Action(
                "Add this folder",
                "folder-add",
                enabled =
                    enabled && listing != null && view.canAdd(connection, directory, listing.path),
                look = Look.FILLED,
            ) {
                if (listing != null && connection != null)
                    projects.add(
                        view,
                        connection,
                        listing.path,
                        if (sharing) alsoOn else emptyList(),
                    )
            }
            if (view.loading || projects.adding)
                LinearProgressIndicator(Modifier.testTag("folder-loading"))
            view.addError?.let {
                MessageLine(it)
                if (view.uncertain)
                    Action("Dismiss", "dismiss-add-error", onClick = view::dismissAddError)
            }
            view.error?.let {
                MessageLine(it)
                Action("Try again", "folder-retry", enabled = enabled, onClick = view::retry)
            }
            val existing =
                listing?.takeIf { view.alreadyAdded(it, directory) }?.path ?: view.duplicate
            if (existing != null && connection != null) {
                Text("${existing.marked()} is already a project.")
                val epoch = directory.cursor?.epoch
                if (directory.projectAt(existing) != null && epoch != null)
                    Action("Open", "folder-open", enabled = enabled) {
                        projects.openFolder(existing, epoch)
                    }
            }
        }
        if (listing != null) {
            if (listing.entries.isEmpty())
                item {
                    Text(
                        if (view.hidden) "No folders here"
                        else "No folders here. Hidden folders are not shown."
                    )
                }
            itemsIndexed(listing.entries) { index, entry ->
                val path = entryPath(listing.path, entry.name)
                val description = buildList {
                    add(entry.name.marked())
                    if (entry.git) add("Git repository")
                    if (entry.link) add("Link")
                    if (entry.project != null) add("already added")
                    if (!entry.readable) add("No access")
                }
                    .joinToString(", ")
                Text(
                    description,
                    Modifier.fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("folder-$index")
                        .clickable(enabled && entry.readable && validClientPath(path)) {
                            view.navigate(path)
                        }
                        .clearAndSetSemantics { contentDescription = description }
                        .padding(vertical = 12.dp),
                )
            }
            if (listing.truncated)
                item { Text("Some folders are not shown. Type a path to open one.") }
        }
    }
}

private val AddWay.words
    get() =
        when (this) {
            AddWay.NEW -> "New folder"
            AddWay.GITHUB -> "From GitHub"
            AddWay.EXISTING -> "Existing folder"
        }

private val AddWay.tag
    get() =
        when (this) {
            AddWay.NEW -> "project-new"
            AddWay.GITHUB -> "project-github"
            AddWay.EXISTING -> "project-existing"
        }

@Composable
private fun NewFolder(view: FolderBrowser, projects: MachineProjects, connection: Connected) {
    val name = folderName(view.newName.text)
    Column(
        Modifier.fillMaxWidth()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        Text(
            "Makes an empty folder: ${(name?.let { entryPath(NEW_PROJECTS_FOLDER, it) } ?: NEW_PROJECTS_FOLDER).marked()}",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        ProjectField(
            view.newName,
            "Name of your project",
            "new-folder",
            !projects.adding,
            view::nameFolder,
            "Make folder",
            !projects.adding && name != null && view.newNameError == null,
            view.newNameError,
        ) {
            projects.create(view, connection)
        }
        if (projects.adding) LinearProgressIndicator(Modifier.testTag("making-folder"))
    }
}
