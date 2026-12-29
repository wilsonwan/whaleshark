package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ContentKind
import io.github.wilsonwan.whaleshark.protocol.FileContent
import io.github.wilsonwan.whaleshark.protocol.FilePage
import io.github.wilsonwan.whaleshark.protocol.LibraryEntry
import io.github.wilsonwan.whaleshark.protocol.LibraryThread
import io.github.wilsonwan.whaleshark.protocol.MissionLibrary
import io.github.wilsonwan.whaleshark.protocol.RemovedEntry
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val sheetSide = 16.dp
private val readKinds =
    setOf(
        LibraryKind.TEXT,
        LibraryKind.TABLE,
        LibraryKind.PAGE,
        LibraryKind.DRAWING,
        LibraryKind.PICTURE,
    )
private const val SVG_BYTES = 1024L * 1024
private const val NEXT_ROWS = 4

/** What is open over a page of a project: a list, a file in front of it, and its details. */
@Composable
internal fun LibrarySheets(host: LibraryHost) {
    val opening = host.opening
    opening.thread?.let { ThreadFilesSheet(host, it) { opening.thread = null } }
    if (opening.removed) RemovedFilesSheet(host) { opening.removed = false }
    opening.file?.let { file -> key(file.id) { FileSheet(host, file) { opening.file = null } } }
    opening.details?.let { DetailsSheet(host, it) { opening.details = null } }
}

/** The files of one thread, the newest first. */
@Composable
private fun ThreadFilesSheet(host: LibraryHost, thread: LibraryThread, close: () -> Unit) =
    Sheet(
        "Files of ${thread.title}",
        close,
        tall = true,
        heading = false,
        under = { SheetTop(thread.title, close) },
    ) {
        val rows = host.desk.shelf?.ofThreads?.get(thread.id).orEmpty()
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("thread-files"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            if (rows.isEmpty()) nothing("There are no files here now.")
            items(rows, { it.entry.id }) { LibraryLine(it, host, "thread-file") }
        }
        UndoInSheet(host)
    }

/** The line with Undo lies below a sheet, so an open one shows it itself. */
@Composable
private fun UndoInSheet(host: LibraryHost) {
    val library = host.sessions.library
    LifecycleStartEffect(library) {
        library.sheets++
        onStopOrDispose { library.sheets-- }
    }
    LibraryUndo(host.sessions)
}

@Composable
private fun SheetTop(
    title: String,
    close: () -> Unit,
    under: @Composable ColumnScope.() -> Unit = {},
    actions: @Composable () -> Unit = { Box(Modifier.size(touchTarget)) },
) =
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconAction(LineIcons.x, "Close", "close-files", onClick = close)
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            FileWords(
                title,
                MaterialTheme.typography.titleMedium,
                Modifier.semantics { heading() },
                align = TextAlign.Center,
            )
            under()
        }
        actions()
    }

/** The bytes of an open file and what they are shown as. */
@Stable
private class OpenLibraryFile(
    private val host: LibraryHost,
    val entry: LibraryEntry,
    private val scope: CoroutineScope,
) : FileReading {
    override val machine
        get() = host.sessions

    override var loading by mutableStateOf(false)
        private set

    override var failure by mutableStateOf<SessionResult.Failure?>(null)
        private set

    override var visible by mutableStateOf(false)
    val kind = entry.kindShown

    /** The text, once it is read, unless the file is none. */
    var book by mutableStateOf<FileBook?>(null)
        private set

    var picture by mutableStateOf<DecodedPicture?>(null)
        private set

    /** Whether the bytes are not what the type says. */
    var other by mutableStateOf(false)
        private set

    fun start() {
        if (loading || kind !in readKinds || book != null || picture != null || other) return
        loading = true
        failure = null
        scope.launch {
            val library = machine.library
            val whole = kind == LibraryKind.PICTURE || entry.size <= HELD_BYTES
            val read =
                if (whole) library.whole(host.desk, entry)
                else host.desk.bytes(entry, HELD_BYTES + CUT_ROOM)
            when (read) {
                is SessionResult.Failure -> failure = read
                is SessionResult.Success -> show(read.value)
            }
            loading = false
        }
    }

    private suspend fun show(data: ByteArray) {
        if (kind == LibraryKind.PICTURE) {
            picture = withContext(machine.worker) { decodePicture(data, fullRoom) }
            other = picture == null
            return
        }
        if (kind == LibraryKind.DRAWING && entry.size <= SVG_BYTES)
            picture = machine.drawSvg(data, fullRoom)
        val opened = withContext(machine.worker) { bookOf(entry, data) }
        if (opened == null) other = true else book = opened
    }

    override fun nextPage() = Unit

    override fun reload() = start()

    companion object {
        /** So many bytes more than a text can hold say that it was cut. */
        private const val CUT_ROOM = 8L

        private fun bookOf(entry: LibraryEntry, data: ByteArray): FileBook? {
            var end = data.size
            if (end < entry.size) {
                while (end > 0 && data[end - 1].toInt() and 0xc0 == 0x80) end--
                if (end > 0 && data[end - 1].toInt() and 0xc0 == 0xc0) end--
            }
            val text = textOf(if (end == data.size) data else data.copyOf(end)) ?: return null
            val page =
                FilePage(
                    entry.version.orEmpty(),
                    entry.size,
                    0,
                    end.toLong().takeIf { it < entry.size },
                    FileContent(ContentKind.TEXT, text),
                )
            return FileBook(entry.path).also { it.accept(page, 0, checking = false) }
        }
    }
}

@Composable
private fun FileSheet(host: LibraryHost, opened: LibraryEntry, close: () -> Unit) {
    val shelf = host.desk.shelf
    val entry = shelf?.byId?.get(opened.id) ?: opened
    val name = nameOf(entry.path)
    val scope = rememberCoroutineScope()
    val reading = remember { OpenLibraryFile(host, opened, scope) }
    LifecycleStartEffect(reading) {
        reading.visible = true
        onStopOrDispose { reading.visible = false }
    }
    LaunchedEffect(host.connected) { reading.start() }
    Sheet(
        name,
        close,
        tall = true,
        heading = false,
        under = {
            SheetTop(
                name,
                close,
                {
                    val style = MaterialTheme.typography.bodySmall
                    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
                    Row(Modifier.semantics(mergeDescendants = true) {}.testTag("file-who")) {
                        val who = Modifier.weight(1f, fill = false)
                        FileWords(host.who(entry), style, who, quiet)
                        FileWords(" · ${since(entry.createdAt, host.now)}", style, color = quiet)
                    }
                },
            ) {
                FileActions(host, entry)
            }
        },
    ) {
        Column(Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp).testTag("open-file")) {
            val side = Modifier.padding(horizontal = sheetSide)
            host.work(entry)?.let { work ->
                Row(
                    side.fillMaxWidth().heightIn(min = touchTarget),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterVertically,
                ) {
                    WorkWords(work, Modifier.weight(1f))
                    WorkStop(work) { host.stop(entry) }
                }
            }
            if (shelf != null && opened.removedAt == null && opened.id !in shelf.byId)
                FileGone(shelf.byPath[opened.path]?.takeIf { !it.folder }) {
                    host.opening.file = it
                }
            FileContents(host, reading, Modifier.weight(1f))
        }
    }
}

@Composable
private fun FileActions(host: LibraryHost, entry: LibraryEntry) {
    var menu by remember { mutableStateOf(false) }
    IconAction(LineIcons.download, "Download", "file-download") { host.saveAs(entry) }
    Box {
        IconAction(LineIcons.ellipsisVertical, "More actions", "file-menu") { menu = true }
        RoundMenu(menu, { menu = false }) { LibraryMenu(host.entries(entry)) { menu = false } }
    }
}

@Composable
private fun FileGone(newer: LibraryEntry?, show: (LibraryEntry) -> Unit) =
    Row(
        Modifier.fillMaxWidth().padding(horizontal = sheetSide).heightIn(min = touchTarget),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            "This file is no longer in the project",
            Modifier.weight(1f).testTag("file-gone").semantics {
                liveRegion = LiveRegionMode.Polite
            },
            style = MaterialTheme.typography.bodyMedium,
        )
        if (newer != null) Chip("Show the new one", "file-newer") { show(newer) }
    }

@Composable
private fun ColumnScope.FileContents(
    host: LibraryHost,
    reading: OpenLibraryFile,
    modifier: Modifier,
) {
    val entry = reading.entry
    val name = nameOf(entry.path)
    val book = reading.book
    val picture = reading.picture
    val failure = reading.failure
    val side = Modifier.fillMaxWidth().padding(horizontal = sheetSide)
    when {
        reading.kind == LibraryKind.SOUND || reading.kind == LibraryKind.FILM ->
            Column(modifier.then(side).verticalScroll(rememberScrollState())) {
                if (host.connected)
                    MediaFile(
                        host.sessions,
                        host.desk.mediaSource(entry),
                        entry.path,
                        entry.version,
                    )
                else MessageLine(NEEDS_CONNECTION)
                QuietWords(fileSize(entry.size))
            }
        reading.other || reading.kind !in readKinds -> PlainFile(host, entry, modifier)
        reading.kind == LibraryKind.PICTURE && picture != null ->
            Box(modifier) { Drawn(picture, name) }
        book != null -> Column(modifier.then(side)) { TextFile(reading, book, picture) }
        failure != null -> Box(side) { FailureLine(failure.message, "file-retry", reading::start) }
        else -> Box(side) { Caption("Loading…", Modifier.testTag("file-loading")) }
    }
}

@Composable
private fun Drawn(picture: DecodedPicture, name: String) =
    ZoomablePicture(
        remember(picture) { picture.bitmap.asImageBitmap() },
        picture.size,
        "Picture, $name",
        remember(picture) { PictureZoom() },
        Modifier.testTag("file-picture"),
    )

@Composable
private fun ColumnScope.TextFile(
    reading: OpenLibraryFile,
    book: FileBook,
    picture: DecodedPicture?,
) {
    val entry = reading.entry
    val view =
        when (reading.kind) {
            LibraryKind.PAGE -> FileView.Html.takeIf { book.whole && entry.size > 0 }
            LibraryKind.DRAWING -> FileView.Svg.takeIf { picture != null }
            LibraryKind.TABLE ->
                if (entry.path.endsWith(".tsv", ignoreCase = true)) FileView.Tsv else FileView.Csv
            else ->
                FileView.Markdown.takeIf { entry.mediaType == "text/markdown" && book.fitsInMemory }
        }
    when (val shown = view?.takeUnless { fileViewChoice(book, it) }) {
        FileView.Html -> {
            val scripts = entry.origin == LibraryEntry.AGENT
            val note = if (scripts) null else "Scripts do not run in a page that a person added."
            HtmlPage(reading, book, sheetSide, scripts, note)
        }
        FileView.Svg -> Box(Modifier.weight(1f)) { picture?.let { Drawn(it, nameOf(entry.path)) } }
        null ->
            FileText(reading, book, rememberLazyListState()) {
                if (book.clipped)
                    Text(
                        "The rest of this file (${fileSize(book.size)}) is not shown on the phone."
                    )
            }
        else -> {
            if (book.clipped && shown == FileView.Markdown)
                Caption("The rest of this file is not shown on the phone.")
            ShownText(reading, book, shown)
        }
    }
}

/** What the app cannot show. */
@Composable
private fun PlainFile(host: LibraryHost, entry: LibraryEntry, modifier: Modifier) =
    Column(
        modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(sheetSide)
            .testTag("plain-file"),
        Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(
            entry.kindShown.icon,
            contentDescription = null,
            Modifier.size(librarySign),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FileWords(
            nameOf(entry.path),
            MaterialTheme.typography.titleMedium,
            align = TextAlign.Center,
            lines = 3,
        )
        QuietWords("${entry.kindShown.words} · ${fileSize(entry.size)}")
        Action("Open in another app", "plain-open", look = Look.FILLED) {
            host.openElsewhere(entry)
        }
        Action("Download", "plain-download") { host.saveAs(entry) }
    }

@Composable
private fun DetailsSheet(host: LibraryHost, opened: LibraryEntry, close: () -> Unit) =
    Sheet("Details", close) {
        val shelf = host.desk.shelf
        val entry = shelf?.byId?.get(opened.id) ?: opened
        val folder = folderOf(entry.path)
        val thread = entry.thread?.let { host.toThread(it.id) }
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Detail("Name", nameOf(entry.path))
            Detail("Kind", entry.kindShown.words)
            if (entry.folder)
                Detail("Files", filesCounted((shelf?.row(entry)?.files ?: 0).toLong()))
            else Detail("Size", fileSize(entry.size))
            Detail("Folder", folder.ifEmpty { "All files" })
            Detail("Added", dated(entry.createdAt))
            Box(Modifier.testTag("details-who")) {
                Detail("Added by", host.who(entry), thread) {
                    if (thread != null)
                        Icon(
                            LineIcons.chevronRight,
                            contentDescription = null,
                            Modifier.padding(end = 12.dp).size(18.dp),
                        )
                }
            }
        }
    }

private fun dated(at: Long): String =
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        .format(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()))

/** What was removed from one project, read page after page. */
@Stable
private class RemovedFiles(private val host: LibraryHost, private val scope: CoroutineScope) {
    private val desk = host.desk
    val entries = mutableStateListOf<RemovedEntry>()
    private var next: Long? = null

    /** Whether the last page is read. */
    var whole by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    /** What came back is refused for this reason. */
    var refusal by mutableStateOf<String?>(null)
    var question by mutableStateOf<LibraryEntry?>(null)
    var busy by mutableStateOf<String?>(null)
        private set

    private var loading = false
    private var again = false

    /** Reads from the last one on again, and keeps what is shown until then. */
    fun refresh() {
        if (loading) again = true else read(null)
    }

    fun more() {
        if (!loading && !whole && failure == null) read(next)
    }

    fun retry() = read(next)

    private fun read(before: Long?) {
        val connection = host.sessions.connection
        if (connection == null) {
            if (entries.isEmpty()) failure = NEEDS_CONNECTION
            return
        }
        loading = true
        failure = null
        scope.launch {
            load(connection, before)
            loading = false
            if (again) {
                again = false
                read(null)
            }
        }
    }

    private suspend fun load(connection: Connected, before: Long?) {
        val call = MissionLibrary.removed(desk.id, before)
        when (val result = host.sessions.actions.missions(connection, call)) {
            is SessionResult.Failure -> failure = result.message
            is SessionResult.Success -> {
                val page = result.value
                if (before == null) entries.clear()
                val known = entries.mapTo(HashSet()) { it.entry.id }
                entries += page.entries.filter { it.entry.id !in known }
                next = page.next
                whole = page.next == null
            }
        }
    }

    fun bringBack(entry: LibraryEntry, replace: Boolean = false) {
        if (busy != null) return
        busy = entry.id
        refusal = null
        scope.launch {
            when (val result = desk.act(MissionLibrary.bringBack(desk.id, entry.id, replace))) {
                is SessionResult.Success -> entries.removeAll { it.entry.id == entry.id }
                is SessionResult.Failure ->
                    if (result.code == "conflict" && !replace) question = entry
                    else refusal = result.message
            }
            busy = null
        }
    }
}

@Composable
private fun RemovedFilesSheet(host: LibraryHost, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val removed = remember { RemovedFiles(host, scope) }
    val list = rememberLazyListState()
    val directory by host.sessions.link.directory.snapshot.collectAsState()
    val changed = remember(directory) { host.sessions.library.state(host.desk.id)?.changedAt }
    LaunchedEffect(changed, host.connected) { removed.refresh() }
    LaunchedEffect(removed) {
        snapshotFlow {
            val last = list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1
            removed.entries.size to (last >= removed.entries.size - NEXT_ROWS)
        }
            .collect { (count, near) -> if (count > 0 && near) removed.more() }
    }
    Sheet(
        "Removed files",
        close,
        tall = true,
        heading = false,
        under = { SheetTop("Removed files", close) },
    ) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("removed-list"),
            list,
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            item("about") {
                Box(missionSide.padding(bottom = 8.dp)) {
                    QuietWords("Nothing is deleted for good. All of it can be brought back.")
                }
            }
            removed.refusal?.let { item("refusal") { Problem(it) { removed.refusal = null } } }
            items(removed.entries, { it.entry.id }) { RemovedLine(host, removed, it) }
            removed.failure?.let {
                item("failure") {
                    Box(missionSide) { FailureLine(it, "removed-retry", removed::retry) }
                }
            }
            if (removed.entries.isEmpty() && removed.failure == null)
                nothing(if (removed.whole) "Nothing was removed." else "Loading…")
        }
    }
    removed.question?.let { entry ->
        val name = "“${nameOf(entry.path)}”"
        val joins = entry.folder && host.desk.shelf?.byPath?.get(entry.path)?.folder == true
        AlertDialog(
            onDismissRequest = { removed.question = null },
            modifier = Modifier.testTag("bring-back-question"),
            title = {
                FileWords(
                    if (joins)
                        "$name has other files with the same names now. " +
                            "Bring the old ones back in their place?"
                    else "There is another $name now. Bring this one back in its place?",
                    MaterialTheme.typography.titleLarge,
                    lines = 5,
                )
            },
            confirmButton = {
                Action("Replace", "bring-back-replace", look = Look.FILLED) {
                    removed.question = null
                    removed.bringBack(entry, replace = true)
                }
            },
            dismissButton = {
                Action("Cancel", "bring-back-cancel") { removed.question = null }
            },
        )
    }
}

@Composable
private fun RemovedLine(host: LibraryHost, removed: RemovedFiles, gone: RemovedEntry) {
    val entry = gone.entry
    val large = rowLines() > 1
    val button =
        @Composable {
            if (!host.archived)
                Chip(
                    "Bring back",
                    "bring-back-${entry.id}",
                    label = "Bring back ${nameOf(entry.path)}",
                    enabled = host.connected && removed.busy == null,
                ) {
                    removed.bringBack(entry)
                }
        }
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (entry.folder) Modifier
                else Modifier.clickable(role = Role.Button) { host.open(entry) }
            )
            .testTag("removed-${entry.id}")
            .heightIn(min = 64.dp)
            .then(missionSide)
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        LibrarySign(host, LibraryRow(entry))
        Column(Modifier.weight(1f)) {
            FileWords(
                nameOf(entry.path),
                MaterialTheme.typography.bodyLarge,
                lines = rowLines(),
            )
            val folder = folderOf(entry.path)
            if (folder.isNotEmpty()) RemovedWords(folder)
            RemovedWords(whenRemoved(entry, host.now))
            if (entry.folder && gone.files > 0)
                RemovedWords(
                    if (gone.files == 1L) "1 file comes back with it"
                    else "${gone.files} files come back with it"
                )
            if (large) button()
        }
        if (!large) button()
    }
}

private fun whenRemoved(entry: LibraryEntry, now: Long): String {
    val at = since(entry.removedAt ?: now, now).let { if (it == "now") "just now" else it }
    return if (entry.replacedBy != null) "Replaced $at" else "Removed $at"
}

@Composable
private fun RemovedWords(text: String) =
    FileWords(
        text,
        MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        lines = rowLines(),
    )
