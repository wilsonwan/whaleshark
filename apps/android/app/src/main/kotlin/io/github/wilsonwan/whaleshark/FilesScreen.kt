package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal fun fileLabel(text: String) =
    revealHidden(
        buildString {
            for (c in text) if (c.isISOControl() || c == '\u2028' || c == '\u2029')
                append("⟨U+${c.code.toString(16).uppercase().padStart(4,'0')}⟩")
            else append(c)
        }
    )

internal fun snippet(line: SearchLine, highlight: SpanStyle) = buildAnnotatedString {
    if (line.cut == Cut.START || line.cut == Cut.BOTH) append("…")
    val end = line.column + (line.length ?: 0)
    append(fileLabel(line.text.substring(0, line.column)))
    withStyle(highlight) { append(fileLabel(line.text.substring(line.column, end))) }
    append(fileLabel(line.text.substring(end)))
    if (line.cut == Cut.END || line.cut == Cut.BOTH) append("…")
}

@Composable
internal fun FilesRoute(
    machine: Machine,
    sessions: MachineSessions,
    id: String,
    active: Boolean,
    back: () -> Unit,
) {
    val directory = machine.directory()
    val row = directory.entities[EntityKey("session", id)]?.let(directory::sessionRow)
    val title = row?.title ?: "Session"
    val files =
        retain(sessions, id, directory.cursor?.epoch) {
            val first = sessions.fileToOpen
            sessions.fileToOpen = null
            SessionFiles(sessions, id, first)
        }
    val changes =
        retain(sessions, id, directory.cursor?.epoch) {
            sessions.changes(id).also { it.enter() }
        }
    val connection = sessions.link.state.collectAsState().value as? Connected
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(files, active, lifecycle, connection) {
        fun observe() {
            val shown = active && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            files.observe(shown, connection)
            changes.observe(shown, connection)
        }
        val observer = LifecycleEventObserver { _, _ -> observe() }
        lifecycle.addObserver(observer)
        observe()
        onDispose {
            lifecycle.removeObserver(observer)
            files.observe(false, connection)
            changes.observe(false, connection)
        }
    }
    val running = row?.session?.running == true
    val worked = remember(changes) { mutableStateOf(running) }
    LaunchedEffect(changes, running) {
        if (worked.value && !running) changes.load()
        worked.value = running
    }
    val links =
        row?.linked?.let {
            linkedAction(it) {
                back()
                sessions.links.open(id)
            }
        }
    key(files, changes) {
        if (changes.work.publishing) PullForm(sessions, changes, title)
        else
            FilesScreen(files, title, changes, sessions, links) { request ->
                if (request != null) sessions.composer?.takeIf { it.id == id }?.suggest(request)
                back()
            }
    }
}

@Composable
internal fun FilesScreen(
    files: SessionFiles,
    title: String,
    changes: SessionChanges? = null,
    machine: MachineSessions? = null,
    links: HeaderAction? = null,
    close: (request: String?) -> Unit,
) {
    val book = files.book
    val browser = rememberLazyListState()
    val results = rememberLazyListState()
    val change = changes?.opening
    val tabs =
        changes != null &&
            book == null &&
            !files.opensFirst &&
            files.view == FileView.BROWSE &&
            change == null
    val listingChanges = tabs && changes.showing
    val back = { if (changes?.close() != true && !files.back()) close(null) }
    BackHandler(change != null || book != null || files.view != FileView.BROWSE) { back() }
    val context = LocalContext.current
    Page(
        when {
            change != null -> "Change"
            book != null || files.opensFirst -> "File"
            files.view == FileView.SEARCH -> "Search in files"
            files.view == FileView.FIND -> "Go to file"
            else -> "Files"
        },
        back,
        Modifier.testTag("files"),
        menu = if (listingChanges) gitMenu(changes) else emptyList(),
        bottom =
            if (listingChanges && machine != null)
                ({ room -> GitPanel(machine, changes, room) { close(it) } })
            else null,
        actions =
            listOfNotNull(
                links?.takeIf { listingChanges },
                book?.let {
                    HeaderAction(LineIcons.copy, "Copy path", "copy-path") {
                        context
                            .getSystemService(ClipboardManager::class.java)
                            .setPrimaryClip(ClipData.newPlainText("Path", it.path))
                    }
                },
            ),
        detail = {
            val path = change?.path ?: book?.path ?: files.first?.path
            Text(
                fileLabel(path ?: title.prefixPoints(100)),
                if (path == null) Modifier else Modifier.testTag("file-title"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                inlineContent = marks,
                maxLines = 1,
                overflow = if (path == null) TextOverflow.Ellipsis else TextOverflow.StartEllipsis,
                style = MaterialTheme.typography.bodySmall,
            )
        },
    ) {
        if (change != null) ChangeDiff(changes)
        else
            Column(
                Modifier.padding(horizontal = 12.dp)
                    .padding(top = if (book != null || files.opensFirst) cornerRoom() else 0.dp)
            ) {
                if (tabs)
                    Segments(
                        listOf(
                            Segment("Changes", "tab-changes"),
                            Segment("All files", "tab-all-files"),
                        ),
                        if (changes.showing) 0 else 1,
                        Modifier.padding(top = 8.dp),
                    ) {
                        changes.showing = it == 0
                    }
                if (listingChanges) {
                    if (machine != null) ChangesList(machine, changes)
                    return@Column
                }
                if (book == null && !files.opensFirst)
                    when (files.view) {
                        FileView.BROWSE -> {
                            Row(
                                Modifier.horizontalScroll(rememberScrollState())
                                    .padding(top = 8.dp),
                                Arrangement.spacedBy(8.dp),
                            ) {
                                Action("Search", "files-search") { files.show(FileView.SEARCH) }
                                Action("Go to file", "files-find") { files.show(FileView.FIND) }
                                Action("Refresh", "files-refresh") {
                                    files.browse(files.path, true)
                                }
                            }
                            Breadcrumbs(files)
                        }
                        else -> Query(files)
                    }
                files.failure?.let {
                    Text(
                        files.message(it),
                        color = MaterialTheme.colorScheme.error,
                        modifier =
                            Modifier.heightIn(max = 96.dp).verticalScroll(rememberScrollState()),
                    )
                    Action("Try again", "files-retry") { files.retry() }
                }
                if (files.loading) Text("Loading…", Modifier.testTag("files-loading"))
                if (book != null) key(book) { FileLines(files, book) }
                else if (!files.opensFirst)
                    when (files.view) {
                        FileView.BROWSE -> Browser(files, browser, changes)
                        else -> Results(files, results)
                    }
            }
    }
}

@Composable
private fun Breadcrumbs(files: SessionFiles) {
    val path = files.path
    val segments = remember(path) { path.split('/').filter { it.isNotEmpty() } }
    val scroll = rememberLazyListState()
    LaunchedEffect(path) { scroll.scrollToItem(segments.size) }
    LazyRow(state = scroll, modifier = Modifier.testTag("file-path")) {
        item { Action("Root", "file-root") { files.browse("") } }
        itemsIndexed(segments) { index, part ->
            TextButton(
                onClick = { files.browse(segments.take(index + 1).joinToString("/")) },
                modifier =
                    Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp, maxWidth = 220.dp)
                        .testTag("file-part-$index"),
            ) {
                Text(
                    fileLabel(part),
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun Browser(files: SessionFiles, state: LazyListState, changes: SessionChanges?) {
    val listing = files.listing
    val path = files.path
    val changed = changes?.status
    val marked = remember(changed, path) { changes?.marks(path).orEmpty() }
    val keys =
        remember(listing) {
            val counts = mutableMapOf<String, Int>()
            listing?.entries.orEmpty().map { entry ->
                val occurrence = counts.getOrDefault(entry.name, 0)
                counts[entry.name] = occurrence + 1
                if (occurrence == 0) entry.name else "${entry.name}\u0000$occurrence"
            }
        }
    PullToRefreshBox(files.loading, { files.browse(files.path, true) }, Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize().testTag("file-entries"), state) {
            if (listing != null) {
                item {
                    Column {
                        listing.notes().forEach { Text(it) }
                        if (listing.entries.isEmpty()) Text("This folder is empty.")
                    }
                }
                itemsIndexed(listing.entries, key = { index, _ -> keys[index] }) { index, entry ->
                    Entry(entry, index, marked[entry.name]) { files.enter(entry) }
                }
            }
        }
    }
}

private fun FileEntry.description() =
    when (kind) {
        EntryKind.FOLDER -> "Folder"
        EntryKind.FILE -> fileSize(checkNotNull(size))
        EntryKind.OTHER -> "Other"
        EntryKind.LINK ->
            when (link?.to) {
                LinkKind.FILE -> "Link to file"
                LinkKind.FOLDER ->
                    if (link?.target == null) "Folder link unavailable" else "Link to folder"
                LinkKind.BROKEN -> "Broken link"
                LinkKind.OUTSIDE -> "Link outside the working folder"
                else -> "Link to other"
            }
    }

@Composable
private fun Entry(entry: FileEntry, index: Int, mark: FileMark?, open: () -> Unit) {
    val enabled =
        entry.kind == EntryKind.FOLDER ||
            entry.kind == EntryKind.FILE ||
            entry.link?.to == LinkKind.FILE ||
            (entry.link?.to == LinkKind.FOLDER && entry.link?.target != null)
    val icon =
        when (entry.kind) {
            EntryKind.FILE -> "▤"
            EntryKind.FOLDER -> "📁"
            EntryKind.LINK -> "↗"
            EntryKind.OTHER -> "◇"
        }
    val name = fileLabel(entry.name)
    val detail =
        fileLabel(
            listOfNotNull(mark?.label, entry.description()).joinToString(" · ") +
                (entry.link?.target?.let { " → " + it.ifEmpty { "Root" } } ?: "")
        )
    val ignored = entry.ignored == true
    val color =
        if (ignored) LocalWhalesharkColors.current[ColorTokens.textMuted]
        else MaterialTheme.colorScheme.onSurface
    Row(
        Modifier.fileRow("entry-$index")
            .then(if (enabled) Modifier.clickable(onClick = open) else Modifier)
            .semantics(mergeDescendants = true) {
                contentDescription =
                    "${name.text}, ${detail.text}" + if (ignored) ", ignored" else ""
            }
    ) {
        Text(icon, Modifier.padding(end = 8.dp), color = color)
        Column {
            Text(
                name,
                inlineContent = marks,
                color = color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                detail,
                inlineContent = marks,
                color = color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private fun Modifier.fileRow(tag: String) = fillMaxWidth().heightIn(min = 48.dp).testTag(tag)

@Composable
private fun Query(files: SessionFiles) {
    val search = files.view == FileView.SEARCH
    OutlinedTextField(
        files.query,
        { files.change(it) },
        Modifier.fileRow("file-query"),
        singleLine = true,
        label = { Text(if (search) "Search" else "File name") },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { files.submit() }),
    )
    if (search)
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            FilterChip(
                files.matchCase,
                { files.change(files.query, case = !files.matchCase) },
                { Text("Match case") },
                Modifier.heightIn(min = 48.dp).testTag("file-case"),
            )
            FilterChip(
                files.regex,
                { files.change(files.query, pattern = !files.regex) },
                { Text("Regular expression") },
                Modifier.heightIn(min = 48.dp).testTag("file-regex"),
            )
        }
}

@Composable
private fun Results(files: SessionFiles, state: LazyListState) {
    LaunchedEffect(files.query, files.regex, files.matchCase) {
        if (files.book == null && files.search == null && files.found == null) state.scrollToItem(0)
    }
    LazyColumn(Modifier.fillMaxSize().testTag("file-results"), state) {
        files.found?.let { found ->
            if (!found.complete) item { Text("Not every file was searched.") }
            if (found.paths.isEmpty()) item { Text("No file matches.") }
            itemsIndexed(found.paths) { index, path ->
                Column(Modifier.fileRow("found-$index").clickable { files.open(path) }) {
                    Text(fileLabel(path.substringAfterLast('/')), inlineContent = marks)
                    Text(
                        fileLabel(path.substringBeforeLast('/', "")),
                        inlineContent = marks,
                        color = LocalWhalesharkColors.current[ColorTokens.textMuted],
                    )
                }
            }
        }
        files.search?.let { result ->
            item { Column { result.summary().forEach { Text(it) } } }
            result.files.forEachIndexed { index, file ->
                item {
                    Text(
                        fileLabel("${file.path} (${file.lines.size+file.more})"),
                        inlineContent = marks,
                    )
                }
                itemsIndexed(file.lines) { n, line ->
                    val style =
                        SpanStyle(
                            background = MaterialTheme.colorScheme.tertiaryContainer,
                            color = MaterialTheme.colorScheme.onTertiaryContainer,
                        )
                    Row(
                        Modifier.fileRow("match-$index-$n").clickable {
                            files.open(file.path, line.line)
                        }
                    ) {
                        Text("${line.line}  ")
                        Text(snippet(line, style), inlineContent = marks)
                    }
                }
                if (file.more > 0) item { Text("${file.more} more matching lines") }
            }
        }
    }
}

@Composable
private fun FileLines(files: SessionFiles, book: FileBook) {
    val state = rememberLazyListState()
    if (book.changed) {
        Text("This file changed on disk.")
        Action("Reload", "file-reload") {
            files.open(book.path, state.firstVisibleItemIndex + 1L, false)
        }
    }
    if (book.kind != ContentKind.TEXT) {
        val notice =
            @Composable {
                Text(fileSize(book.size))
                Text(fileNotice(book.kind, book.path))
            }
        val store = files.pictures
        val version = book.version
        if (version == null || !isPictureName(book.path) || !store.offers(store.connection))
            return notice()
        val picture =
            remember(book, version) {
                Picture(
                    ImageSource.File(files.session, book.path, version),
                    book.path.substringAfterLast('/'),
                )
            }
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            FilePicture(store, listOf(picture), picture, "Picture, ${picture.name}") { words ->
                Text(words)
            }
            Text(
                fileSize(book.size),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        return
    }
    if (book.beyond) Text("This line is beyond what can be shown on the phone.")
    if (book.clipped)
        Text("The rest of this file (${fileSize(book.size)}) is not shown on the phone.")
    if (book.lines == 0 && book.revision > 0 && book.next == null) Text("This file is empty.")
    LaunchedEffect(book.lines, book.jump) {
        val line = book.jump ?: return@LaunchedEffect
        if (line <= book.lines) {
            state.scrollToItem(line.toInt() - 1)
            book.jump = null
        }
    }
    LaunchedEffect(book.revision, files.loading, files.failure) {
        snapshotFlow {
            (state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1) >= book.lines - 4
        }
            .collect { if (it) files.nextPage() }
    }
    val revision = book.revision
    val digits = book.lines.toString().length
    SelectionContainer {
        LazyColumn(
            Modifier.fillMaxSize().testTag("file-lines").horizontalScroll(rememberScrollState()),
            state,
        ) {
            items(book.lines) { index ->
                val number = index + 1L
                val highlighted = book.mark && book.target == number
                val row =
                    if (highlighted)
                        Modifier.background(MaterialTheme.colorScheme.secondaryContainer)
                    else Modifier
                Row(row.testTag("line-$number")) {
                    Text(
                        "${number.toString().padStart(digits)}  ",
                        fontFamily = FontFamily.Monospace,
                    )
                    Text(
                        remember(index, revision) { revealHidden(book.line(index)) },
                        inlineContent = marks,
                        fontFamily = FontFamily.Monospace,
                        softWrap = false,
                    )
                }
            }
        }
    }
}
