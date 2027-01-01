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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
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
    val folder = row?.session?.project
    val shown = remember(folder) { mutableStateOf<Pair<SessionFiles, SessionChanges>?>(null) }
    fun left() =
        shown.value?.let { (files, changes) ->
            if (changes.history) return@let null
            FilesLeft(
                changes.showing,
                changes.work.publishing,
                changes.choosing,
                changes.left,
                files.left,
                folder,
            )
        }
    val saved = (rememberLeftOff { left()?.saved() } as List<*>?)?.let(FilesLeft::of)
    val before = saved?.takeIf { it.project == null || it.project == folder }
    val files =
        retain(sessions, id, directory.cursor?.epoch, folder) {
            val first = sessions.fileToOpen
            sessions.fileToOpen = null
            val from = before?.let { left() ?: it }
            SessionFiles(sessions, id, first, from?.files ?: FolderPlace())
        }
    val changes =
        retain(sessions, id, directory.cursor?.epoch, folder) {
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
    val advanced = project?.gitAutoPullStatus?.state == "updated"
    val wasAdvanced = remember(changes) { mutableStateOf(advanced) }
    LaunchedEffect(changes, advanced) {
        if (advanced && !wasAdvanced.value) {
            changes.load()
            if (!changes.showing) files.refresh()
        }
        wasAdvanced.value = advanced
    }
    val worked = remember(changes) { mutableStateOf(running) }
    LaunchedEffect(changes, running) {
        if (!worked.value && running && changes.reviewingTurn && changes.requestedTurn == null)
            changes.retryHistory()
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
                    FilesScreen(
                        files,
                        project?.name ?: title,
                        changes,
                        row?.session?.project,
                        close = back,
                    )
                }
        }
    }
}

@Composable
internal fun PdfUploadPage(route: String, machine: MachineSessions, back: () -> Unit) {
    val file = remember(route) { PdfUpload.of(route) }
    Page(fileLabel(file.name).text, back, Modifier.testTag("pdf-upload")) {
        Column(Modifier.padding(horizontal = filesSide).padding(top = cornerRoom())) {
            if (machine.offersPdf())
                PdfFile(machine, MediaSource.Upload(file.id), file.name, file.size)
            else MessageLine("This file is not available.")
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
    /** For the page of one file of a thread: opens that, or null when there is none to open. */
    thread: ThreadOfFile? = null,
    close: () -> Unit,
) {
    val book = files.book
    val browser = rememberLazyListState()
    val results = rememberLazyListState()
    val comments = changes?.comments
    if (comments != null) ForgetsRemoved(comments)
    val back = {
        if (comments?.selection != null) comments.clearSelection() else if (!files.back()) close()
    }
    BackHandler(book != null || files.returning != null || files.searching) { back() }
    val context = LocalContext.current
    val contents = book?.let { key(it) { rememberContentsCopy(files, it) } }
    val numbered = book != null && showsLines(files, book)
    val hasBar = book != null && !book.fitsInMemory && numbered
    val linked = files.linkedItem != null
    val opened = book?.path ?: (files.returning ?: files.first)?.path
    Page(
        opened?.let { fileLabel(it.substringAfterLast('/')).text } ?: "Files",
        back,
        Modifier.testTag("files"),
        bottom =
            if (comments == null) null
            else
                { room ->
                    ReviewPanel(comments, room, close) { path, place ->
                        when {
                            place.origin != "file" || book == null || book.path != path -> null
                            book.changed -> false
                            files.loading || files.failure != null || !book.canReview -> null
                            else -> book.passage(place.first, place.line) == place
                        }
                    }
                },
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
                thread?.action(),
            ),
        detail = {
            if (linked)
                Text(
                    "Read only · Outside the session folder",
                    style = MaterialTheme.typography.bodySmall,
                )
            else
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
            if (linked && opened != null)
                SelectionContainer {
                    Text(
                        fileLabel(opened),
                        Modifier.testTag("file-title")
                            .heightIn(max = 100.dp)
                            .verticalScroll(rememberScrollState()),
                        inlineContent = marks,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            if (opened == null) FileField(files)
            contents?.Problem()
            val gone = thread?.takeIf { files.failure?.code in goneFiles }
            files.failure
                ?.takeUnless { hasBar && files.failsHere && gone == null }
                ?.let {
                    Column(Modifier.padding(8.dp)) {
                        if (gone != null) return@Column gone.Gone()
                        MessageLine(files.message(it))
                        Action("Try again", "files-retry") { files.retry() }
                    }
                }
            if (!linked && project != null)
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
            if (
                files.loading &&
                    book?.rest != Rest.LOADING &&
                    (opened != null || files.searching && files.search == null)
            )
                Caption(
                    if (opened != null) "Loading…" else "Searching…",
                    Modifier.padding(8.dp).testTag("files-loading"),
                )
            when {
                book != null -> key(book) { FileLines(files, book, thread != null, comments) }
                opened != null -> Unit
                files.searching -> FileResults(files, results, changes)
                else -> FileBrowser(files, browser, changes)
            }
        }
    }
}

/** The view that the file can have beside its lines. */
@Composable
private fun offeredView(files: SessionFiles, book: FileBook): FileView? {
    val connection = files.pictures.connection
    return book.view()?.takeIf {
        FILE_VIEWS in connection?.features.orEmpty() &&
            (it != FileView.Svg || files.linkedItem == null && files.pictures.offers(connection))
    }
}

@Composable
private fun isMedia(files: SessionFiles, book: FileBook) =
    files.linkedItem == null &&
        book.version != null &&
        isMediaName(book.path) &&
        MEDIA in files.pictures.connection?.features.orEmpty()

@Composable
private fun showsLines(files: SessionFiles, book: FileBook) =
    book.version != null &&
        book.kind == ContentKind.TEXT &&
        !isMedia(files, book) &&
        !(isPdfName(book.path) && files.machine.offersPdf()) &&
        offeredView(files, book)?.let { book.isRaw(it) } != false

@Composable
private fun FileLines(
    files: SessionFiles,
    book: FileBook,
    tries: Boolean,
    comments: ReviewComments?,
) {
    val state = rememberLazyListState()
    val store = files.pictures
    val connection = store.connection
    val view = offeredView(files, book)
    val shown = view?.takeUnless { fileViewChoice(book, it) }
    DisposableEffect(files, state, shown) {
        files.line = { if (shown == null) state.firstVisibleItemIndex + 1L else null }
        onDispose { files.line = { null } }
    }
    if (book.changed && shown != FileView.Html) {
        Text("This file changed on disk.")
        Action(if (tries) "Try again" else "Reload", "file-reload") { files.reload() }
    }
    if (shown != null) LaunchedEffect(book) { files.stop() }
    if (book.version != null && isPdfName(book.path) && files.machine.offersPdf()) {
        if (!book.changed)
            PdfFile(
                files.machine,
                MediaSource.File(files.session, book.path),
                book.path.substringAfterLast('/'),
                book.size,
                book.version,
                files::reload,
            )
        return
    }
    if (isMedia(files, book)) {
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
            files.linkedItem != null ||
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
    FileText(files, book, state, comments) { if (!book.fitsInMemory) LoadBar(files, book, state) }
}

/**
 * The lines of a text file, with more of them while the person scrolls. Above them, [rest] says how
 * it is with what comes after the beginning of a large file.
 */
@Composable
internal fun FileText(
    files: FileReading,
    book: FileBook,
    state: LazyListState,
    comments: ReviewComments? = null,
    rest: @Composable () -> Unit,
) {
    LaunchedEffect(book) { book.colours.follow(files.machine.worker) }
    if (book.colours.tooLarge) Caption("This file is too large for colours.")
    if (book.beyond) MissingLine(book)
    rest()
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
    val digits = if (book.fitsInMemory) book.lines.toString().length else LARGE_FILE_DIGITS
    val complete = book.canReview && !files.loading && files.failure == null
    val review = comments?.takeIf { complete }
    if (review != null)
        Caption(
            "Tap a number to comment. Hold to select a range.",
            Modifier.padding(vertical = 4.dp),
        )
    var width by remember { mutableIntStateOf(0) }
    val minimumWidth = with(LocalDensity.current) { width.toDp() }
    val selection = review?.selection?.takeIf { it.path == book.path }
    val editing = review?.open?.takeIf { it.path == book.path }
    val selectedPlace =
        (selection?.place ?: editing?.place)?.takeIf {
            it.origin == "file" && book.passage(it.first, it.line) == it
        }
    val content: @Composable () -> Unit = {
        LazyColumn(
            Modifier.fillMaxSize()
                .nestedScroll(remember(book) { ScrollWatch(book::scrolled) })
                .testTag("file-lines")
                .onSizeChanged { width = it.width }
                .horizontalScroll(rememberScrollState()),
            state,
        ) {
            items(book.lines) { index ->
                val number = index + 1L
                val marked =
                    selectedPlace != null && number in selectedPlace.first..selectedPlace.line
                val highlighted = book.mark && book.target == number
                val row =
                    if (marked)
                        Modifier.widthIn(min = minimumWidth)
                            .background(MaterialTheme.colorScheme.primaryContainer)
                    else if (highlighted)
                        Modifier.background(MaterialTheme.colorScheme.secondaryContainer)
                    else Modifier
                Row(row.testTag("line-$number"), verticalAlignment = Alignment.CenterVertically) {
                    val label: @Composable () -> Unit = {
                        Text(
                            "${number.toString().padStart(digits)}  ",
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    if (comments != null && book.fitsInMemory)
                        FileNumber(
                            review,
                            book,
                            number,
                            marked,
                            selection?.choosingEnd == true,
                            label,
                        )
                    else if (complete) DisableSelection(label) else label()
                    val inked = book.colours.lines.getOrNull(index).orEmpty()
                    Text(
                        remember(index, revision, inked, palette) {
                            val code = buildAnnotatedString {
                                append(book.line(index))
                                for ((start, end, ink) in inked) addStyle(
                                    ink.style(palette),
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
    if (complete && book.quotable)
        Selectable(source = { fileSource(book.path, it) }, content = content)
    else SelectionContainer(content = content)
}

@Composable
private fun FileNumber(
    comments: ReviewComments?,
    book: FileBook,
    number: Long,
    marked: Boolean,
    choosing: Boolean,
    label: @Composable () -> Unit,
) {
    val size = Modifier.sizeIn(minWidth = touchTarget, minHeight = touchTarget)
    if (comments == null) {
        Box(size, contentAlignment = Alignment.CenterEnd) { label() }
        return
    }
    fun choose() {
        val place = book.passage(number, number) ?: return
        comments.choose(book.path, place) { anchor ->
            if (book.passage(anchor.line, anchor.line) != anchor) null
            else book.passage(anchor.line, number)?.let { ReviewSelection(book.path, it, false) }
        }
    }
    DisableSelection {
        Box(
            size
                .testTag("line-number-$number")
                .combinedClickable(
                    enabled = !comments.busy,
                    onClickLabel = if (choosing) "End range" else "Comment",
                    onLongClickLabel = "Start range",
                    onLongClick = {
                        book.passage(number, number)?.let { comments.hold(book.path, it) }
                    },
                    onClick = ::choose,
                )
                .semantics {
                    contentDescription = "Line $number"
                    selected = marked
                },
            contentAlignment = Alignment.CenterEnd,
        ) {
            label()
        }
    }
}

/** Room for the numbers of all lines that fit, so that the lines stay where they are. */
private const val LARGE_FILE_DIGITS = 7

private class ScrollWatch(private val scrolled: () -> Unit) : NestedScrollConnection {
    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && available.y != 0f) scrolled()
        return Offset.Zero
    }
}

@Composable
private fun MissingLine(book: FileBook) {
    when (book.rest) {
        Rest.LOADED -> Unit
        Rest.FULL,
        Rest.NOT_TEXT -> Text("This line is beyond what can be shown on the phone.")
        else -> Text("Line ${book.target?.grouped()} is not loaded yet.")
    }
}

internal val FileBook.quotable
    get() =
        canReview &&
            path.substringAfterLast('.', "").lowercase() in setOf("md", "markdown", "mdown", "mkd")

private val FileBook.canReview
    get() =
        next == null && !changed && !clipped && revision > 0 && whole && kind == ContentKind.TEXT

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
