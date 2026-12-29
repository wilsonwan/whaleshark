package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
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
    val shown = remember { mutableStateOf<Pair<SessionFiles, SessionChanges>?>(null) }
    fun left() =
        shown.value?.let { (files, changes) ->
            if (changes.history) return@let null
            FilesLeft(
                changes.showing,
                changes.work.publishing,
                changes.choosing,
                changes.left,
                files.left,
            )
        }
    val before = (rememberLeftOff { left()?.saved() } as List<*>?)?.let(FilesLeft::of)
    val files =
        retain(sessions, id, directory.cursor?.epoch) {
            val first = sessions.fileToOpen
            sessions.fileToOpen = null
            val from = before?.let { left() ?: it }
            SessionFiles(sessions, id, first, from?.files ?: FolderPlace())
        }
    val changes =
        retain(sessions, id, directory.cursor?.epoch) {
            sessions.changes(id).also { it.enter(before?.let { left() ?: it }) }
        }
    SideEffect { shown.value = files to changes }
    val connection = sessions.link.state.collectAsState().value as? Connected
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(files, active, lifecycle, connection) {
        fun observe() {
            val shown = active && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            files.observe(shown && !changes.showing, connection)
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
    val project = row?.session?.project?.let { projectOf(sessions, it) }
    val running = row?.session?.running == true
    val worked = remember(changes) { mutableStateOf(running) }
    LaunchedEffect(changes, running) {
        if (worked.value && !running) {
            changes.load()
            if (!changes.showing) files.refresh()
        }
        worked.value = running
    }
    val openLinks = {
        back()
        sessions.links.open(id)
    }
    val linked = row?.linked
    val links = linked?.let { linkedAction(it, openLinks) }
    LaunchedEffect(changes, row?.session?.pullRequest) { changes.work.pullChanged() }
    key(files, changes) {
        when {
            changes.work.publishing -> PullForm(sessions, changes, title)
            changes.showing ->
                ChangesPage(sessions, changes, title, links, openLinks.takeIf { linked != null }) {
                    request ->
                    if (request != null) sessions.composer?.takeIf { it.id == id }?.suggest(request)
                    back()
                }
            else ->
                CompositionLocalProvider(LocalQuotes provides sessions.quoteActions(id, back)) {
                    FilesScreen(files, project?.name ?: title, changes, row?.session?.project, back)
                }
        }
    }
}

private val filesSide = 12.dp

@Composable
internal fun FilesScreen(
    files: SessionFiles,
    place: String,
    changes: SessionChanges? = null,
    project: String? = null,
    close: () -> Unit,
) {
    val book = files.book
    val browser = rememberLazyListState()
    val results = rememberLazyListState()
    val back = { if (!files.back()) close() }
    BackHandler(book != null || files.returning != null || files.searching) { back() }
    val context = LocalContext.current
    val contents = book?.let { key(it) { rememberContentsCopy(files, it) } }
    val opened = book?.path ?: (files.returning ?: files.first)?.path
    Page(
        opened?.let { fileLabel(it.substringAfterLast('/')).text } ?: "Files",
        back,
        Modifier.testTag("files"),
        actions =
            listOfNotNull(
                book?.let {
                    HeaderAction(LineIcons.copy, "Copy path", "copy-path") {
                        context
                            .getSystemService(ClipboardManager::class.java)
                            .setPrimaryClip(ClipData.newPlainText("Path", it.path))
                    }
                },
                contents?.action(large = !book.fitsInMemory),
            ),
        detail = {
            Text(
                fileLabel(opened?.takeIf { '/' in it } ?: place.prefixPoints(100)),
                if (opened == null) Modifier else Modifier.testTag("file-title"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                inlineContent = marks,
                maxLines = 1,
                overflow =
                    if (opened == null) TextOverflow.Ellipsis else TextOverflow.StartEllipsis,
                style = MaterialTheme.typography.bodySmall,
            )
        },
    ) {
        Column(
            Modifier.padding(horizontal = filesSide)
                .padding(top = if (opened != null) cornerRoom() else 12.dp)
        ) {
            if (opened == null) FileField(files)
            contents?.Problem()
            files.failure?.let {
                Column(Modifier.padding(8.dp)) {
                    MessageLine(files.message(it))
                    Action("Try again", "files-retry") { files.retry() }
                }
            }
            if (project != null)
                RelocateFolder(
                    files.machine,
                    project,
                    when (files.failure?.code) {
                        "worktree_missing" -> null
                        "not_found" -> if (files.folderGone) true else null
                        else -> false
                    },
                    files::retry,
                )
            if (files.loading && (opened != null || files.searching && files.search == null))
                Caption(
                    if (opened != null) "Loading…" else "Searching…",
                    Modifier.padding(8.dp).testTag("files-loading"),
                )
            when {
                book != null -> key(book) { FileLines(files, book) }
                opened != null -> Unit
                files.searching -> FileResults(files, results, changes)
                else -> FileBrowser(files, browser, changes)
            }
        }
    }
}

@Composable
private fun FileLines(files: SessionFiles, book: FileBook) {
    val state = rememberLazyListState()
    val store = files.pictures
    val connection = store.connection
    val view =
        book.view()?.takeIf {
            FILE_VIEWS in connection?.features.orEmpty() &&
                (it != FileView.Svg || store.offers(connection))
        }
    val shown = view?.takeUnless { fileViewChoice(book, it) }
    DisposableEffect(files, state, shown) {
        files.line = { if (shown == null) state.firstVisibleItemIndex + 1L else null }
        onDispose { files.line = { null } }
    }
    if (book.changed && shown != FileView.Html) {
        Text("This file changed on disk.")
        Action("Reload", "file-reload") { files.reload() }
    }
    if (book.version != null && isMediaName(book.path) && MEDIA in connection?.features.orEmpty()) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            MediaFile(
                files.machine,
                MediaSource.File(files.session, book.path),
                book.path,
                book.version,
            )
            Text(fileSize(book.size), style = MaterialTheme.typography.bodySmall)
        }
        return
    }
    if (shown == FileView.Html) return HtmlPage(files, book, filesSide)
    if (shown != null && shown != FileView.Svg) return ShownText(files, book, shown)
    if (book.kind != ContentKind.TEXT || shown == FileView.Svg) {
        val notice =
            @Composable {
                Text(fileSize(book.size))
                Text(fileNotice(book.kind, book.path))
            }
        val version = book.version
        if (
            version == null ||
                (shown == null && (!isPictureName(book.path) || !store.offers(connection)))
        )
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
                if (shown == FileView.Svg) LaunchedEffect(book) { book.raw = true } else Text(words)
            }
            Text(
                fileSize(book.size),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        return
    }
    FileText(files, book, state)
}

/** The lines of a text file, with more of them while the person scrolls. */
@Composable
internal fun FileText(files: FileReading, book: FileBook, state: LazyListState) {
    LaunchedEffect(book) { book.colours.follow(files.machine.worker) }
    if (book.colours.tooLarge) Caption("This file is too large for colours.")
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
    val palette = LocalWhalesharkColors.current
    val digits = book.lines.toString().length
    val complete = book.quotable && !files.loading && files.failure == null
    val content: @Composable () -> Unit = {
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
                    val label: @Composable () -> Unit = {
                        Text(
                            "${number.toString().padStart(digits)}  ",
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    if (complete) DisableSelection(label) else label()
                    val inked = book.colours.lines.getOrNull(index).orEmpty()
                    Text(
                        remember(index, revision, inked, palette) {
                            val code = buildAnnotatedString {
                                append(book.line(index))
                                for ((start, end, ink) in inked) addStyle(
                                    SpanStyle(palette[ink.token]),
                                    start,
                                    end,
                                )
                            }
                            buildAnnotatedString {
                                pushStringAnnotation("line", number.toString())
                                append(markedText(code))
                                pop()
                            }
                        },
                        inlineContent = marks,
                        fontFamily = FontFamily.Monospace,
                        softWrap = false,
                    )
                }
            }
        }
    }
    if (complete) Selectable(source = { fileSource(book.path, it) }, content = content)
    else SelectionContainer(content = content)
}

internal val FileBook.quotable
    get() =
        next == null &&
            !changed &&
            !clipped &&
            revision > 0 &&
            path.substringAfterLast('.', "").lowercase() in setOf("md", "markdown", "mdown", "mkd")

internal fun fileSource(path: String, texts: List<AnnotatedString>): String? {
    val lines =
        texts
            .filter { it.isNotBlank() }
            .map {
                it.getStringAnnotations("line", 0, it.length).firstOrNull()?.item?.toIntOrNull()
                    ?: return null
            }
    val first = lines.minOrNull() ?: return null
    val last = lines.max()
    return if (first == last) "$path:$first" else "$path:$first-$last"
}
