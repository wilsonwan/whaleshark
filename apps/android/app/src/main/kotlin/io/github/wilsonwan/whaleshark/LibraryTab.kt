package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val librarySign = 40.dp
private val libraryRow = 64.dp
private val signCorner = RoundedCornerShape(10.dp)
private const val FAILURES_SHOWN = 5
private const val SEARCHING = "?"

/** The way that the person went into the folders and the search, and how each list was left. */
@Stable
internal class LibraryTrail {
    /** Paths of folders, and the words of a search after a "?", which no path begins with. */
    private var steps by mutableStateOf(emptyList<String>())
    private val lists = mutableMapOf<String, LazyListState>()

    val deep
        get() = steps.isNotEmpty()

    val folder
        get() = steps.lastOrNull()?.takeIf { !it.startsWith(SEARCHING) }.orEmpty()

    /** The words of the open search. */
    val search
        get() = steps.lastOrNull()?.takeIf { it.startsWith(SEARCHING) }?.drop(1)

    val list
        get() = lists.getOrPut(if (search == null) folder else SEARCHING) { LazyListState() }

    fun search(words: String) {
        if (search != null) steps = steps.dropLast(1)
        lists.remove(SEARCHING)
        steps = steps + (SEARCHING + words)
    }

    fun enter(folder: String) {
        lists.remove(folder)
        steps = steps + folder
    }

    fun back() {
        steps = steps.dropLast(1)
    }

    /** Goes to a folder above the open one, or to the root for an empty [folder]. */
    fun goTo(folder: String) {
        val at = steps.lastIndexOf(folder)
        steps =
            when {
                folder.isEmpty() -> emptyList()
                at >= 0 -> steps.take(at + 1)
                else -> foldersAbove(folder) + folder
            }
    }

    fun closeSearch() {
        steps = steps.filterNot { it.startsWith(SEARCHING) }
    }

    companion object {
        val saver =
            listSaver<LibraryTrail, Any>({
                listOf(
                    ArrayList(it.steps),
                    ArrayList(it.lists.keys),
                    ArrayList(it.lists.values.map(LazyListState::firstVisibleItemIndex)),
                    ArrayList(it.lists.values.map(LazyListState::firstVisibleItemScrollOffset)),
                )
            }) { (steps, folders, indices, offsets) ->
                LibraryTrail().apply {
                    this.steps = (steps as List<*>).map { it as String }
                    (folders as List<*>).forEachIndexed { at, folder ->
                        lists[folder as String] =
                            LazyListState(
                                (indices as List<*>)[at] as Int,
                                (offsets as List<*>)[at] as Int,
                            )
                    }
                }
            }
    }
}

/** What the tab Files lists now. */
internal class LibraryTab(
    val host: LibraryHost,
    val trail: LibraryTrail,
    val rows: List<LibraryRow>,
    val pinned: List<LibraryRow>,
    /** Whether the files were changed since there are any. */
    val changed: Boolean,
) {
    val archived
        get() = host.archived

    fun actions(open: Boolean) =
        if (!open) emptyList()
        else
            listOf(
                HeaderAction(LineIcons.search, "Search the files", "search-files") {
                    trail.search("")
                }
            )

    fun search(open: Boolean): HeaderSearch? {
        val words = trail.search?.takeIf { open } ?: return null
        return HeaderSearch(
            words,
            "Search the files",
            "files-search",
            trail::search,
            close = trail::back,
        )
    }

    fun back(open: Boolean, leave: (() -> Unit)?) = if (open && trail.deep) trail::back else leave
}

/** Null while the server of the project keeps no files. */
@Composable
internal fun rememberLibraryTab(
    source: HomeSource,
    id: String,
    row: EntityData.Mission?,
    doors: MissionDoors,
    now: Long,
): LibraryTab? {
    val sessions = source.sessions ?: return null
    val library = row?.library ?: return null
    val host =
        rememberLibraryHost(sessions, id, row.session, row.archivedAt != null, now) { thread ->
            source.directory
                .threadSession(sessions, id, thread)
                ?.takeIf { source.directory.session(it) != null }
                ?.let { { doors.session(it) } }
        }
    val trail = rememberSaveable(sessions, id, saver = LibraryTrail.saver) { LibraryTrail() }
    SideEffect { host.enter = trail::enter }
    val shelf = host.desk.shelf
    val folder = shelf?.nearest(trail.folder) ?: trail.folder
    LaunchedEffect(folder, trail.folder) { if (trail.folder != folder) trail.goTo(folder) }
    val search = trail.search
    val rows =
        remember(shelf, folder, search) {
            when {
                shelf == null -> emptyList()
                search != null -> shelf.found(search)
                else -> shelf.inFolder(folder)
            }
        }
    val pinned = if (trail.deep) emptyList() else shelf?.pinned.orEmpty()
    return LibraryTab(host, trail, rows, pinned, library.changedAt > 0)
}

internal fun LazyListScope.library(tab: LibraryTab) {
    val host = tab.host
    val desk = host.desk
    val shelf = desk.shelf
    val search = tab.trail.search
    val folder = tab.trail.folder
    item("adding") { AddingLines(desk, host.sessions) }
    desk.problem?.let { item("files-problem") { Problem(it) { desk.problem = null } } }
    desk.failure?.let {
        item("files-failure") { Box(missionSide) { FailureLine(it, "files-retry", desk::retry) } }
    }
    if (search == null && folder.isNotEmpty()) item("path") { LibraryPath(folder, tab.trail::goTo) }
    if (shelf == null) {
        if (host.connected && desk.failure == null) nothing("Loading the files…")
        return
    }
    when {
        tab.rows.isNotEmpty() -> Unit
        search != null -> nothing("No files match “$search”.")
        folder.isNotEmpty() -> nothing("This folder is empty.")
        tab.archived -> nothing("This project has no files.")
        else -> item("no-files") { NoFiles(Modifier.fillParentMaxHeight(0.7f)) }
    }
    if (tab.pinned.isNotEmpty()) {
        heading("Pinned")
        items(tab.pinned, { "pinned-${it.entry.id}" }, { "file" }) {
            LibraryLine(it, host, "pinned")
        }
        heading("All files")
    }
    items(tab.rows, { "file-${it.entry.id}" }, { "file" }) { LibraryLine(it, host) }
    if (tab.changed && search == null && folder.isEmpty())
        item("removed-files") {
            Row(
                Modifier.fillMaxWidth()
                    .padding(top = 8.dp)
                    .clickable(role = Role.Button) { host.opening.removed = true }
                    .testTag("removed-files")
                    .heightIn(min = touchTarget)
                    .then(missionSide),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                QuietWords("Removed files")
            }
        }
    if (!tab.archived) item("room") { Spacer(Modifier.height(plusSize + plusMargin)) }
}

@Composable
private fun NoFiles(modifier: Modifier) =
    Column(
        missionSide.fillMaxWidth().then(modifier).padding(vertical = 24.dp).testTag("no-files"),
        Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(
            LineIcons.file,
            contentDescription = null,
            Modifier.size(librarySign),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text("No files yet", style = MaterialTheme.typography.titleMedium)
        Text(
            "Threads can read what you add, and what they make for the project shows up here.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyMedium,
        )
    }

/** The folders down to the open one, each of which leads back to it. */
@Composable
private fun LibraryPath(folder: String, goTo: (String) -> Unit) {
    val scroll = rememberScrollState()
    LaunchedEffect(folder, scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    Row(
        Modifier.fillMaxWidth()
            .padding(top = 4.dp)
            .horizontalScroll(scroll)
            .padding(horizontal = 12.dp)
            .testTag("files-path"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (path in listOf("") + foldersAbove(folder)) key(path) {
            Box(
                Modifier.clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button) { goTo(path) }
                    .testTag("path-$path")
                    .heightIn(min = touchTarget)
                    .padding(horizontal = 8.dp),
                Alignment.Center,
            ) {
                FileWords(
                    if (path.isEmpty()) "All files" else nameOf(path),
                    MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Icon(
                LineIcons.chevronRight,
                contentDescription = null,
                Modifier.size(16.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        FileWords(
            nameOf(folder),
            MaterialTheme.typography.bodyMedium,
            Modifier.padding(horizontal = 8.dp).semantics { heading() },
        )
    }
}

/** Words of others on one line, such as the name of a file. */
@Composable
internal fun FileWords(
    text: String,
    style: TextStyle,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    align: TextAlign? = null,
    lines: Int = 1,
) =
    Text(
        remember(text) { revealHidden(text.oneLine()) },
        modifier,
        color = color,
        textAlign = align,
        inlineContent = marks,
        maxLines = lines,
        overflow = TextOverflow.Ellipsis,
        style = style,
    )

/** A file or folder of a project. [group] sets the same one apart where it stands twice. */
@Composable
internal fun LibraryLine(row: LibraryRow, host: LibraryHost, group: String = "file") {
    val entry = row.entry
    var menu by remember { mutableStateOf(false) }
    val work = host.work(entry)
    Box(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth()
                .background(if (menu) fillColor() else Color.Transparent)
                .testTag("$group-${entry.path}")
                .combinedClickable(
                    role = Role.Button,
                    onLongClickLabel = "More actions",
                    onLongClick = { menu = true },
                    onClick = { host.open(entry) },
                )
                .semantics {
                    customActions =
                        host
                            .entries(entry)
                            .filter { it.enabled }
                            .map {
                                CustomAccessibilityAction(it.label) {
                                    it.act()
                                    true
                                }
                            }
                }
                .heightIn(min = libraryRow)
                .padding(start = 20.dp, end = if (work == null) 20.dp else 8.dp)
                .padding(vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            LibrarySign(host, row)
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    FileWords(
                        nameOf(entry.path),
                        MaterialTheme.typography.bodyLarge,
                        Modifier.weight(1f, fill = false),
                        lines = rowLines(),
                    )
                    if (entry.pinned)
                        Icon(
                            LineIcons.pin,
                            "Pinned",
                            Modifier.padding(start = 8.dp).size(14.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                }
                if (work == null) LibraryFacts(row, host) else WorkWords(work)
            }
            if (work != null) WorkStop(work) { host.stop(entry) }
        }
        RoundMenu(menu, { menu = false }) { LibraryMenu(host.entries(entry)) { menu = false } }
    }
}

/** All that can be done with a file, for a row and for the page of an open file. */
@Composable
internal fun LibraryMenu(entries: List<MenuEntry>, close: () -> Unit) {
    for (entry in entries) key(entry.tag) {
        if (entry.divided) HorizontalDivider(Modifier.padding(vertical = 4.dp))
        MenuItem(
            entry.label,
            entry.icon,
            entry.tag,
            enabled = entry.enabled,
            alert = entry.alert,
        ) {
            close()
            entry.act()
        }
    }
}

@Composable
internal fun WorkWords(work: LibraryWork, modifier: Modifier = Modifier) =
    Text(
        work.words,
        modifier.semantics { liveRegion = LiveRegionMode.Polite },
        color =
            if (work.failed) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
internal fun WorkStop(work: LibraryWork, stop: () -> Unit) {
    if (!work.failed) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
    IconAction(LineIcons.x, if (work.failed) "Dismiss" else "Stop", "file-stop", onClick = stop)
}

/** The size, the age and who added it, of which only the last and the folder are cut. */
@Composable
private fun LibraryFacts(row: LibraryRow, host: LibraryHost) {
    val entry = row.entry
    val place = folderOf(entry.path).takeIf { row.placed && it.isNotEmpty() }
    val facts =
        if (entry.folder) filesCounted(row.files.toLong())
        else "${fileSize(entry.size)} · ${ago(entry.createdAt, host.now)}"
    val who = if (entry.folder) null else host.who(entry)
    if (rowLines() > 1)
        Column {
            place?.let { Fact(it) }
            Fact(facts)
            who?.let { Fact(it) }
        }
    else
        Row {
            place?.let {
                Fact(it, Modifier.weight(1f, fill = false))
                Fact(" · ")
            }
            Fact(facts)
            who?.let {
                Fact(" · ")
                Fact(it, Modifier.weight(1f, fill = false))
            }
        }
}

@Composable
private fun Fact(text: String, modifier: Modifier = Modifier) =
    FileWords(
        text,
        MaterialTheme.typography.bodyMedium,
        modifier,
        MaterialTheme.colorScheme.onSurfaceVariant,
    )

internal val LibraryKind.icon
    get() =
        when (this) {
            LibraryKind.FOLDER -> LineIcons.folder
            LibraryKind.TEXT -> LineIcons.fileText
            LibraryKind.TABLE -> LineIcons.table
            LibraryKind.PAGE -> LineIcons.globe
            LibraryKind.DRAWING,
            LibraryKind.PICTURE -> LineIcons.image
            LibraryKind.SOUND -> LineIcons.audioLines
            LibraryKind.FILM -> LineIcons.film
            LibraryKind.PDF -> LineIcons.fileType
            LibraryKind.OTHER -> LineIcons.file
        }

/** The picture itself, or the icon for its type. */
@Composable
internal fun LibrarySign(host: LibraryHost, row: LibraryRow) {
    val entry = row.entry
    val book = host.sessions.library
    val side = with(LocalDensity.current) { librarySign.roundToPx() }
    val connected = host.connected
    val picture by
        key(entry.id, entry.version) {
            produceState<ImageBitmap?>(book.smallNow(entry), connected) {
                if (value == null)
                    value = book.small(host.desk, entry, PictureRoom(side, side, fill = true))
            }
        }
    Box(
        Modifier.size(librarySign).clip(signCorner).background(fillColor()),
        Alignment.Center,
    ) {
        val image = picture
        if (image != null)
            Image(
                image,
                contentDescription = null,
                Modifier.fillMaxSize().testTag("small-${entry.path}"),
                contentScale = ContentScale.Crop,
            )
        else
            Icon(
                entry.kindShown.icon,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
    }
}

/** How far the adding is, and what was not added. */
@Composable
private fun AddingLines(desk: LibraryDesk, sessions: MachineSessions) {
    val adding = desk.adding
    val kept = sessions.library.kept
    val current = adding.current
    val before = kept.left(sessions.machineId, desk.id)
    if (current == null && !adding.looking && before == 0 && adding.failures.isEmpty()) return
    Column(missionSide.fillMaxWidth().padding(top = 8.dp)) {
        if (current != null || adding.looking)
            AddingLine("Stop adding", "adding-stop", adding::stop) {
                Column(Modifier.weight(1f)) {
                    if (current == null) QuietWords("Getting ready…")
                    else {
                        FileWords(
                            "Adding ${adding.position} of ${adding.total} · " +
                                nameOf(current.path),
                            MaterialTheme.typography.bodyMedium,
                            Modifier.testTag("adding-line").padding(bottom = 6.dp),
                        )
                        ProgressBar(adding.share)
                        if (adding.paused) QuietWords("Waiting for the connection")
                    }
                }
            }
        if (before > 0)
            AddingLine(
                "Dismiss",
                "adding-before",
                { kept.dismiss(sessions.machineId, desk.id, adding.left) },
            ) {
                Text(
                    if (before == 1) "1 file was not added, because the app was closed."
                    else "$before files were not added, because the app was closed.",
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        for ((index, failure) in adding.failures.take(FAILURES_SHOWN).withIndex()) AddingLine(
            "Dismiss",
            "adding-dismiss-$index",
            { adding.dismiss(failure) },
        ) {
            Column(Modifier.weight(1f)) {
                failure.file?.let {
                    FileWords(nameOf(it.path), MaterialTheme.typography.bodyMedium)
                }
                Text(
                    remember(failure) { revealHidden(failure.reason) },
                    color = MaterialTheme.colorScheme.error,
                    inlineContent = marks,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            when (failure.help) {
                AddingHelp.TRY_AGAIN ->
                    Chip("Try again", "adding-again-$index") { adding.help(failure) }
                AddingHelp.REPLACE ->
                    Chip("Replace", "adding-replace-$index") { adding.help(failure) }
                null -> Unit
            }
        }
        val more = adding.failures.size - FAILURES_SHOWN
        if (more > 0)
            AddingLine("Dismiss all", "adding-dismiss-all", adding::dismissAll) {
                Box(Modifier.weight(1f)) { QuietWords("and $more more") }
            }
    }
}

@Composable
internal fun AddingLine(
    label: String,
    tag: String,
    leave: () -> Unit,
    content: @Composable RowScope.() -> Unit,
) =
    Row(
        Modifier.fillMaxWidth().heightIn(min = touchTarget),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        content()
        IconAction(LineIcons.x, label, tag, onClick = leave)
    }
