package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeSource
import kotlinx.coroutines.*

internal enum class FileView {
    BROWSE,
    SEARCH,
    FIND,
}

internal fun searchInput(previous: String, value: String): String =
    if ('\u0000' in value) previous
    else
        value
            .substringBefore('\r')
            .substringBefore('\n')
            .prefixPoints(ProtocolLimits.MAX_SEARCH_QUERY_LENGTH)

internal fun FileListing.notes() = buildList {
    if (ignored == Ignored.UNKNOWN) add("Ignored files could not be marked.")
    if (truncated) {
        val count = if (complete) "$total" else "$total or more"
        add("Showing ${entries.size} of $count entries. Use Go to file or Search to find others.")
    }
    if (unlisted > 0) add("Names skipped because they are not UTF-8: $unlisted")
}

internal fun FileSearch.summary() = buildList {
    if (files.isEmpty() && complete && skipped == 0L) add("No results")
    if (files.isNotEmpty()) add("${files.sumOf { it.lines.size+it.more }} matching lines")
    if (!complete) add("Not every match is shown. Narrow the search.")
    if (skipped > 0)
        add("Matching lines skipped because their paths or text are not UTF-8: $skipped")
}

private class SerialCall {
    private var running: Job? = null

    fun cancel() {
        running?.cancel()
        running = null
    }

    suspend fun <T> run(scope: CoroutineScope, call: suspend () -> T): T {
        running?.join()
        val request =
            scope.async(start = CoroutineStart.LAZY) {
                try {
                    call()
                } finally {
                    if (running === coroutineContext.job) running = null
                }
            }
        running = request
        return request.await()
    }
}

internal class FileRequests(private val clock: TimeSource) {
    private val listings = SerialCall()
    private val finds = SerialCall()
    private var source: Connected? = null
    @Volatile private var nextFind = clock.markNow()

    fun connect(connection: Connected) {
        if (source === connection) return
        source = connection
        listings.cancel()
        finds.cancel()
        nextFind = clock.markNow()
    }

    suspend fun <T> list(scope: CoroutineScope, call: suspend () -> T) = listings.run(scope, call)

    suspend fun <T> find(scope: CoroutineScope, call: suspend () -> T) =
        finds.run(scope) {
            delay(-nextFind.elapsedNow())
            call()
        }

    fun startedFind() {
        nextFind = clock.markNow() + 150.milliseconds
    }
}

private sealed interface Destination {
    class Folder(val path: String) : Destination

    class File(val book: FileBook) : Destination

    class Child(val entry: FileEntry) : Destination
}

/** The files of a [session], or only the [first] one for a page that is opened to show it. */
internal class SessionFiles(
    private val machine: MachineSessions,
    val session: String,
    first: FilePlace? = null,
) {
    private val epoch = machine.link.directory.cursor?.epoch
    private val actions = machine.actions
    val pictures = machine.pictures
    private val listings = linkedMapOf<String, FileListing>()
    var path by mutableStateOf("")
        private set

    var listing by mutableStateOf<FileListing?>(null)
        private set

    var view by mutableStateOf(FileView.BROWSE)
        private set

    var book by mutableStateOf<FileBook?>(null)
        private set

    var query by mutableStateOf("")
        private set

    var regex by mutableStateOf(false)
        private set

    var matchCase by mutableStateOf(false)
        private set

    var search by mutableStateOf<FileSearch?>(null)
        private set

    var found by mutableStateOf<FoundFiles?>(null)
        private set

    var failure by mutableStateOf<Failure?>(null)
        private set

    var loading by mutableStateOf(false)
        private set

    /** The file the page was opened for, until the person opens another. */
    var first by mutableStateOf(first)
        private set

    val opensFirst
        get() = first != null && book == null

    private var visible = false
    private var source: Connected? = null
    private var task: Job? = null
    private val requests = machine.fileRequests
    private var destination: Destination? = null
    private var submitted = false
    private val readCall = SerialCall()
    @Volatile private var revision = 0L
    private var checkPending = false

    private fun current(token: Long, connection: Connected) =
        revision == token &&
            machine.selected.value == session &&
            machine.connection === connection &&
            machine.link.directory.cursor?.epoch == epoch

    private fun pause() {
        revision++
        task?.cancel()
        loading = false
    }

    private fun reset() {
        pause()
        destination = null
        failure = null
    }

    fun observe(active: Boolean, connection: Connected?) {
        if (active == visible && source === connection) return
        val changed = source !== connection
        visible = active
        source = connection
        pause()
        if (changed) {
            failure = null
            destination = null
            readCall.cancel()
            listings.clear()
            listing = null
            search = null
            found = null
        }
        if (!active) return
        if (connection == null) {
            failure = Failure("Not connected.")
            return
        }
        requests.connect(connection)
        if (failure != null && (book == null || destination != null)) return
        if (destination != null) {
            retry()
            return
        }
        val file = book
        if (file != null) {
            if (!file.changed) read(file.version != null)
        } else resumeView()
    }

    private fun resumeView() {
        first?.let {
            return read(false, FileBook(it.path, it.line, it.line != null))
        }
        when (view) {
            FileView.BROWSE -> if (listing == null) browse(path)
            FileView.FIND -> if (found == null) submit()
            FileView.SEARCH ->
                if (search == null) {
                    if (submitted) submit() else change(query)
                }
        }
    }

    fun back(): Boolean {
        reset()
        if (first != null) return false
        when {
            book != null -> {
                readCall.cancel()
                book = null
            }
            view != FileView.BROWSE -> {
                view = FileView.BROWSE
                search = null
                found = null
            }
            else -> return false
        }
        resumeView()
        return true
    }

    private fun <T> request(
        call: suspend (Connected, Long) -> SessionResult<T>?,
        target: Destination? = null,
        success: (T) -> Unit,
    ) {
        reset()
        if (!visible) return
        destination = target
        val connection = source
        val token = revision
        if (connection == null || !current(token, connection)) {
            failure = Failure("Not connected.")
            return
        }
        loading = true
        task =
            machine.scope.launch(start = CoroutineStart.LAZY) {
                if (!current(token, connection)) return@launch
                val result = call(connection, token)
                if (!current(token, connection)) return@launch
                loading = false
                when (result) {
                    is Success -> success(result.value)
                    is Failure ->
                        if (result.code != "superseded" || view != FileView.SEARCH || book != null)
                            failure = result
                    null -> Unit
                }
            }
        task?.start()
    }

    fun browse(folder: String, refresh: Boolean = false) {
        reset()
        val cached = listings[folder]
        if (!refresh && cached != null) {
            display(cached)
            return
        }
        request(
            { connection, token ->
                requests.list(machine.scope) {
                    actions.listing(connection, session, folder) { current(token, connection) }
                }
            },
            Destination.Folder(folder),
        ) { result ->
            if (result.path != folder) failure = Failure("The server returned a different folder.")
            else {
                listings.remove(folder)
                listings[folder] = result
                display(result)
                if (listings.size > 8) listings.remove(listings.keys.first())
            }
        }
    }

    private fun display(result: FileListing) {
        destination = null
        path = result.path
        listing = result
        listings.keys.removeAll { it.isNotEmpty() && it != path && !path.startsWith("$it/") }
    }

    fun enter(entry: FileEntry) {
        val directory = listing ?: return
        val joined = if (directory.path.isEmpty()) entry.name else "${directory.path}/${entry.name}"
        if (entry.link?.to == LinkKind.FOLDER) {
            entry.link?.target?.let { browse(it) }
            return
        }
        if (!validFilePath(joined)) {
            reset()
            destination = Destination.Child(entry)
            failure = Failure("This path is too long.", "invalid_params")
            return
        }
        when {
            entry.kind == EntryKind.FOLDER -> browse(joined)
            entry.kind == EntryKind.FILE || entry.link?.to == LinkKind.FILE -> open(joined)
        }
    }

    fun open(file: String, line: Long? = null, mark: Boolean = line != null) {
        readCall.cancel()
        read(false, FileBook(file, line, mark))
    }

    fun nextPage() {
        if (!loading && failure == null && book?.next != null) read(false)
    }

    private fun read(check: Boolean, opening: FileBook? = null) {
        val file = opening ?: book ?: return
        checkPending = check
        val offset = if (check) 0L else file.next
        request(
            { connection, token ->
                readCall.run(machine.scope) {
                    actions.read(
                        connection,
                        session,
                        file.path,
                        offset,
                        if (check) file.version else null,
                    ) {
                        current(token, connection)
                    }
                }
            },
            opening?.let { Destination.File(it) },
        ) { page ->
            checkPending = false
            if (!file.accept(page, offset ?: 0, check))
                failure = Failure("The server returned an unexpected file page.")
            else {
                destination = null
                book = file
                if ((file.jump ?: 0) > file.lines && file.next != null) nextPage()
            }
        }
    }

    fun show(mode: FileView) {
        reset()
        view = mode
        regex = false
        matchCase = false
        change("")
    }

    fun change(value: String, pattern: Boolean = regex, case: Boolean = matchCase) {
        reset()
        search = null
        found = null
        submitted = false
        regex = pattern
        matchCase = case
        query =
            if (view == FileView.FIND) value.prefixPoints(ProtocolLimits.MAX_FIND_QUERY_LENGTH)
            else searchInput(query, value)
        if (view == FileView.FIND || query.codePointCount(0, query.length) >= 2) submit(true)
    }

    fun submit(typing: Boolean = false) {
        val input = query
        if (view == FileView.FIND) {
            request({ connection, token ->
                requests.find(machine.scope) {
                    if (!current(token, connection)) null
                    else
                        actions.files(connection, FileTarget.Session(session), input) {
                            if (!current(token, connection)) false
                            else {
                                requests.startedFind()
                                true
                            }
                        }
                }
            }) {
                found = it
            }
        } else if (input.isNotEmpty()) {
            submitted = !typing
            request({ connection, token ->
                if (typing) delay(400)
                if (current(token, connection))
                    actions.search(connection, session, path, input, regex, matchCase)
                else null
            }) {
                search = it
            }
        }
    }

    fun retry() {
        when (val target = destination) {
            is Destination.File -> read(false, target.book)
            is Destination.Folder -> browse(target.path, true)
            is Destination.Child -> enter(target.entry)
            null ->
                when {
                    book != null -> read(checkPending)
                    view == FileView.BROWSE -> browse(path, true)
                    else -> submit()
                }
        }
    }

    fun message(error: Failure) =
        when {
            (destination as? Destination.Folder)?.path == "" && error.code == "not_found" ->
                "This session's folder no longer exists."
            destination == null &&
                book == null &&
                view == FileView.SEARCH &&
                regex &&
                error.code == "invalid_params" -> "The regular expression is not valid."
            else -> error.message.take(300)
        }
}
