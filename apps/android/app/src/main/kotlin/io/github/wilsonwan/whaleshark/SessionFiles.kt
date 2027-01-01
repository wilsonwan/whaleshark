package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import java.lang.ref.WeakReference
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeSource
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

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
        add("Showing ${entries.size} of $count entries. Search to find others.")
    }
    if (unlisted > 0) add("Names skipped because they are not UTF-8: $unlisted")
}

internal fun FileSearch.summary() = buildList {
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
    private var large = WeakReference<FileBook>(null)

    /** Makes this the only file of the computer that is held beyond its beginning. */
    fun hold(book: FileBook) {
        large.get()?.takeIf { it !== book }?.release()
        large = WeakReference(book)
    }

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

/**
 * The files of a [session], or only the [first] one for a page that is opened to show it. The page
 * goes on [from] where it was left. It reads while the conversation of [over] is the open one.
 */
internal class SessionFiles(
    override val machine: MachineSessions,
    val session: String,
    first: FilePlace? = null,
    from: FolderPlace = FolderPlace(),
    private val over: String = session,
) : FileReading {
    private val epoch = machine.link.directory.cursor?.epoch
    private val actions = machine.actions
    val pictures = machine.pictures
    private val listings = linkedMapOf<String, FileListing>()
    var path by mutableStateOf(from.folder)
        private set

    var listing by mutableStateOf<FileListing?>(null)
        private set

    var book by mutableStateOf<FileBook?>(null)
        private set

    var query by mutableStateOf(from.query)
        private set

    var regex by mutableStateOf(from.regex)
        private set

    var matchCase by mutableStateOf(from.matchCase)
        private set

    var search by mutableStateOf<FileSearch?>(null)
        private set

    /** The files whose name matches. Those of the text before stay until the new ones are known. */
    var found by mutableStateOf<FoundFiles?>(null)
        private set

    var namesFailed by mutableStateOf(false)
        private set

    val searching
        get() = query.isNotEmpty()

    override var failure by mutableStateOf<Failure?>(null)
        private set

    override var loading by mutableStateOf(false)
        private set

    /** The file the page was opened for, until the person opens another. */
    var first by mutableStateOf(first ?: from.file.takeIf { from.only })
        private set

    /** The file that was open when the page was left, until it is open again. */
    var returning by mutableStateOf(if (first == null) from.file else null)
        private set

    val linkedItem = (first ?: from.file)?.item

    /** The first line of the open file on the page. */
    var line: () -> Long? = { null }

    val left
        get() =
            FolderPlace(
                path,
                query,
                regex,
                matchCase,
                first != null,
                returning
                    ?: book?.let { FilePlace(it.path, it.jump ?: line(), linkedItem) }
                    ?: first,
            )

    val opensFirst
        get() = first != null && book == null

    override var visible by mutableStateOf(false)
        private set

    private var source by mutableStateOf<Connected?>(null)
    val connected
        get() = source != null

    private var loader: Job? = null
    private var task: Job? = null
    private val requests = machine.fileRequests
    private var destination: Destination? = null
    private var submitted = false
    private var namesPending = false

    private enum class SearchRefresh {
        NONE,
        PENDING,
        RUNNING,
    }

    private var searchRefresh = SearchRefresh.NONE
    private val readCall = SerialCall()
    @Volatile private var revision = 0L
    private var checkPending = false

    private fun current(token: Long, connection: Connected) =
        revision == token &&
            machine.selected.value == over &&
            machine.connection === connection &&
            machine.link.directory.cursor?.epoch == epoch

    private fun pause() {
        revision++
        task?.cancel()
        if (searchRefresh == SearchRefresh.RUNNING) searchRefresh = SearchRefresh.PENDING
        loading = false
    }

    /** Ends the loading of a large file. What is here stays. */
    fun stop() {
        loader?.cancel()
        loader = null
        val file = book ?: return
        if (file.rest == Rest.FAILED) failure = null
        file.stop()
    }

    private fun reset() {
        pause()
        if (book?.rest == Rest.FAILED) book?.stop()
        destination = null
        failure = null
    }

    fun observe(active: Boolean, connection: Connected?) {
        if (active == visible && source === connection) return
        stop()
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
        if (
            failure != null &&
                book == null &&
                destination is Destination.File &&
                searchRefresh == SearchRefresh.PENDING
        )
            return submit(typing = !submitted)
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
        returning?.let {
            return read(false, FileBook(it.path, it.line, it.item != null && it.line != null))
        }
        first?.let {
            return read(false, FileBook(it.path, it.line, it.line != null))
        }
        if (!searching) {
            if (listing == null) browse(path)
        } else if (search == null) submit(typing = !submitted) else if (namesPending) retryNames()
    }

    fun back(): Boolean {
        reset()
        if (first != null) return false
        when {
            returning != null -> returning = null
            book != null -> {
                stop()
                readCall.cancel()
                book = null
            }
            searching -> {
                change("")
                return true
            }
            else -> return false
        }
        resumeView()
        return true
    }

    private fun <T> request(
        call: suspend (Connected, Long) -> SessionResult<T>?,
        target: Destination? = null,
        ignoresFailure: () -> Boolean = { false },
        success: (T) -> Unit,
    ) {
        val keepFileRetry =
            searchRefresh == SearchRefresh.PENDING &&
                destination is Destination.File &&
                target == null
        if (keepFileRetry) pause() else reset()
        if (!visible) return
        if (!keepFileRetry) destination = target
        val connection = source
        val token = revision
        if (connection == null || !current(token, connection)) {
            failure = Failure("Not connected.")
            return
        }
        if (book == null && target == null && searchRefresh == SearchRefresh.PENDING)
            searchRefresh = SearchRefresh.RUNNING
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
                        if (
                            !keepFileRetry &&
                                !ignoresFailure() &&
                                (result.code != "superseded" || !searching || book != null)
                        )
                            failure = result
                    null -> Unit
                }
                if (searchRefresh == SearchRefresh.RUNNING) searchRefresh = SearchRefresh.NONE
                if (searchRefresh == SearchRefresh.PENDING && book == null)
                    submit(typing = !submitted)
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

    fun open(file: String, line: Long? = null) {
        stop()
        readCall.cancel()
        read(false, FileBook(file, line, line != null))
    }

    override fun reload() {
        val current = book ?: return
        stop()
        readCall.cancel()
        val line = line()
        current.release()
        read(
            false,
            FileBook(current.path, line?.takeIf { it <= current.lines }).also {
                it.raw = current.raw
            },
        )
    }

    override fun nextPage() {
        val file = book ?: return
        if (!loading && failure == null && file.next != null && file.rest != Rest.LOADING)
            read(false)
    }

    /** Reads a large file from where its text ends to its end, or to what the phone can hold. */
    fun load() {
        val file = book ?: return
        val connection = source ?: return
        if (!visible || !file.canLoad) return
        stop()
        pause()
        failure = null
        requests.hold(file)
        file.startLoading()
        val job =
            machine.scope.launch(start = CoroutineStart.LAZY) {
                try {
                    while (isLoading(file, connection)) loadPage(file, connection)
                } finally {
                    if (loader === coroutineContext.job && file.rest == Rest.LOADING) file.stop()
                }
            }
        loader = job
        job.start()
    }

    private fun isLoading(file: FileBook, connection: Connected) =
        book === file && file.rest == Rest.LOADING && visible && current(revision, connection)

    private suspend fun loadPage(file: FileBook, connection: Connected) {
        val next = file.next
        val offset = next ?: file.held
        val result =
            readCall.run(machine.scope) {
                actions.read(connection, session, file.path, offset, null, linkedItem) {
                    isLoading(file, connection)
                }
            }
        val problem =
            when (result) {
                is Success -> {
                    val page = result.value
                    val piece = withContext(machine.worker) { page.content.text?.let(::FilePiece) }
                    currentCoroutineContext().ensureActive()
                    val fits =
                        if (next != null) file.accept(page, offset, false)
                        else file.extend(page, offset, piece)
                    if (fits) null else Failure("The server returned an unexpected file page.")
                }
                is Failure -> result
                null -> null
            }
        if (problem == null || !isLoading(file, connection)) return
        file.fail()
        failure = problem
    }

    /**
     * The whole text of [file] once the rest of it is read, or null when that does not work out.
     */
    suspend fun whole(file: FileBook): String? {
        while (file === book && !file.whole && file.next != null && failure == null) {
            val from = file.next
            val starts = !loading
            nextPage()
            snapshotFlow { loading }.first { !it }
            if (starts && file.next == from) return null
        }
        return if (file === book && file.whole) file.contents.toString().removePrefix("\uFEFF")
        else null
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
                        linkedItem,
                    ) {
                        current(token, connection)
                    }
                }
            },
            opening?.let { Destination.File(it) },
            ignoresFailure = { check && file.rest == Rest.LOADING },
        ) { page ->
            checkPending = false
            if (!file.accept(page, offset ?: 0, check))
                failure = Failure("The server returned an unexpected file page.")
            else {
                destination = null
                returning = null
                book = file
                if ((file.jump ?: 0) > file.lines && file.next != null) nextPage()
            }
        }
    }

    fun change(value: String, pattern: Boolean = regex, case: Boolean = matchCase) {
        reset()
        search = null
        submitted = false
        query = searchInput(query, value)
        regex = pattern && searching
        matchCase = case && searching
        if (searching) submit(true)
        else {
            searchRefresh = SearchRefresh.NONE
            found = null
            if (listing == null) browse(path)
        }
    }

    /** Finds the files with this name and the lines with these words, in the whole project. */
    fun submit(typing: Boolean = false) {
        val input = query
        if (input.isEmpty()) return
        submitted = !typing
        val points = input.codePointCount(0, input.length)
        val asksWords = !typing || points >= 2
        namesFailed = false
        namesPending = points <= ProtocolLimits.MAX_FIND_QUERY_LENGTH
        if (!namesPending) found = null
        request({ connection, token ->
            coroutineScope {
                val names = async {
                    if (!namesPending) null
                    else {
                        if (typing) delay(NAMES_WAIT)
                        names(connection, token, input)
                    }
                }
                if (!asksWords) names.await()
                else {
                    if (typing) delay(WORDS_WAIT)
                    val words =
                        if (current(token, connection))
                            actions.search(connection, session, "", input, regex, matchCase)
                        else null
                    if (current(token, connection) && searchRefresh != SearchRefresh.PENDING)
                        when (words) {
                            is Success -> search = words.value
                            is Failure ->
                                if (destination == null)
                                    failure = words.takeIf { it.code != "superseded" }
                            null -> Unit
                        }
                    names.await()
                    words
                }
            }
        }) {}
    }

    private fun retryNames() {
        namesPending = true
        request({ connection, token -> names(connection, token, query) as? Success }) {}
    }

    private suspend fun names(connection: Connected, token: Long, input: String) =
        requests
            .find(machine.scope) {
                if (!current(token, connection)) null
                else
                    actions.files(
                        connection,
                        FileTarget.Session(session),
                        input,
                        refresh = searchRefresh == SearchRefresh.RUNNING,
                    ) {
                        current(token, connection).also { if (it) requests.startedFind() }
                    }
            }
            .also { result ->
                if (
                    result != null &&
                        current(token, connection) &&
                        searchRefresh != SearchRefresh.PENDING
                ) {
                    namesPending = false
                    found = (result as? Success)?.value
                    namesFailed =
                        result is Failure &&
                            result.code != "superseded" &&
                            result.code != "unknown_method"
                }
            }

    /** Reads again what is shown. */
    fun refresh() {
        if (!visible) return
        if (searching) {
            search = null
            found = null
            searchRefresh = SearchRefresh.PENDING
            if (book == null && first == null) {
                val retry = (destination as? Destination.File)?.book
                if (retry?.mark == true) destination = Destination.File(FileBook(retry.path))
                if (!loading) submit(typing = !submitted)
                return
            }
        }
        if (loading) return
        val file = book
        if (file != null) {
            if (!file.changed) read(file.version != null)
        } else if (!searching && first == null) browse(path, true)
    }

    fun retry() {
        when (val target = destination) {
            is Destination.File -> read(false, target.book)
            is Destination.Folder -> browse(target.path, true)
            is Destination.Child -> enter(target.entry)
            null ->
                when {
                    book?.rest == Rest.FAILED -> load()
                    book != null -> read(checkPending)
                    first != null -> resumeView()
                    searching && namesFailed && failure == null -> retryNames()
                    searching -> submit()
                    else -> browse(path, true)
                }
        }
    }

    val folderGone
        get() = (destination as? Destination.Folder)?.path == "" && failure?.code == "not_found"

    /** Whether the failure is of the open file, and not of what is opened next. */
    val failsHere
        get() = failure != null && destination == null && book != null

    fun message(error: Failure) =
        when {
            (destination as? Destination.Folder)?.path == "" && error.code == "not_found" ->
                "This session's folder no longer exists."
            destination == null &&
                book == null &&
                searching &&
                regex &&
                error.code == "invalid_params" -> "The regular expression is not valid."
            else -> error.message.take(300)
        }

    private companion object {
        val NAMES_WAIT = 150.milliseconds
        val WORDS_WAIT = 400.milliseconds
    }
}
