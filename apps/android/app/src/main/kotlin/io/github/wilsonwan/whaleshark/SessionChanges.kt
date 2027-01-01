package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.BranchCommit
import io.github.wilsonwan.whaleshark.protocol.BranchCommits
import io.github.wilsonwan.whaleshark.protocol.CommitDetails
import io.github.wilsonwan.whaleshark.protocol.ForgeDiff
import io.github.wilsonwan.whaleshark.protocol.GIT_BRANCH_REVIEW
import io.github.wilsonwan.whaleshark.protocol.GIT_COMMITS
import io.github.wilsonwan.whaleshark.protocol.GIT_TURN_CHANGES
import io.github.wilsonwan.whaleshark.protocol.GitComparison
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.GitStatus
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.TurnChanges
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

internal data class LineCounts(val added: Long, val removed: Long)

internal fun ForgeDiff.count() = added?.let { new -> removed?.let { old -> LineCounts(new, old) } }

/** A change as it was at one time, which the [stamp] names. */
internal class OpenedChange(
    val entry: GitEntry,
    val sides: List<Pair<GitSide, ForgeDiff>>,
    val stamp: String,
    val commit: String? = null,
    val comparison: GitComparison? = null,
)

internal enum class FileMark(val label: String) {
    CHANGED("Changed"),
    NEW("New"),
}

internal val GitEntry.sides
    get() =
        when (kind) {
            GitEntryKind.CHANGED ->
                listOfNotNull(
                    GitSide.STAGED.takeIf { staged != null },
                    GitSide.UNSTAGED.takeIf { unstaged != null },
                )
            GitEntryKind.UNTRACKED -> listOf(GitSide.UNSTAGED)
            GitEntryKind.CONFLICTED -> emptyList()
        }

internal fun List<GitEntry>.readablePaths() = filter {
    it.sides.isNotEmpty()
}
    .map { it.path }
    .toSet()

internal val GitEntry.isNew
    get() =
        kind == GitEntryKind.UNTRACKED ||
            staged == "added" ||
            (unstaged == "added" && staged != "deleted")

internal fun List<GitEntry>.byPath(): Map<String, GitEntry> {
    val files = linkedMapOf<String, GitEntry>()
    for (entry in this) {
        val previous = files.putIfAbsent(entry.path, entry)
        if (previous?.staged == "deleted" && entry.kind == GitEntryKind.UNTRACKED)
            files[entry.path] = previous.copy(unstaged = "added", leftOut = entry.leftOut)
    }
    return files
}

private fun GitStatus.byPath(): GitStatus {
    val repo = repository ?: return this
    val files = repo.entries.byPath()
    if (files.size == repo.entries.size) return this
    return copy(repository = repo.copy(entries = files.values.toList()))
}

internal class SessionChanges(private val machine: MachineSessions, val session: String) {
    private val before = machine.drafts.work.of(machine.machineId, session) ?: WrittenWork()
    val work = GitWork(machine, this, before)
    val comments = ReviewComments(machine, session, before.comment)
    val pictures = machine.pictures

    /** Whether the page with the files shows the changes. */
    var showing by mutableStateOf(machine.filesShowChanges)
        private set

    /** Whether the person sees the changes now. */
    var watched = false
        private set

    /** Whether the person chooses which files go into the commit. */
    var choosing by mutableStateOf(false)

    /** Whether each file shows if it goes into the commit. */
    val showsChoice
        get() = choosing || !work.allChosen

    init {
        machine.drafts.work.follow(machine.machineId, session) {
            work.written.copy(comment = comments.written)
        }
    }

    /** Where the page goes back to once all that is above it was read. */
    var returning by mutableStateOf<ReviewPlace?>(null)

    /** What the page shows first now. */
    var place: () -> ReviewPlace = { ReviewPlace() }

    val left
        get() =
            (returning ?: place()).copy(
                folded = folds.filterValues { it }.keys.toSet(),
                unfolded = folds.filterValues { !it }.keys.toSet(),
            )

    /**
     * Starts anew for a page that opens, or goes on where it was [left]. What was typed for a
     * commit stays.
     */
    fun enter(left: FilesLeft?) {
        comments.clearSelection()
        leaveHistory(restore = false)
        source = null
        status = null
        failure = null
        showing = openTurn != null || (left?.changes ?: machine.filesShowChanges)
        choosing = left?.choosing == true
        returning = left?.review
        if (left == null) comments.save()
        else {
            left.review.folded.associateWithTo(folds) { true }
            left.review.unfolded.associateWithTo(folds) { false }
        }
        if (left?.publishing == true && work.draft != null) work.compose() else work.leaveForm()
    }

    var status by mutableStateOf<GitStatus?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var loading by mutableStateOf(false)
        private set

    /** What was read of the files, by path. One that changed since stays until it is read again. */
    val files = mutableStateMapOf<String, ReviewedFile>()

    /** Why a file could not be read, by path. */
    val failures = mutableStateMapOf<String, String>()

    /** The files the person folded or unfolded, by path. */
    private val folds = mutableStateMapOf<String, Boolean>()

    /** How many times the status was read. */
    var reads by mutableIntStateOf(0)
        private set

    /** The files that were read since the last status. */
    private val current = mutableStateMapOf<String, Unit>()
    private val reading = Semaphore(READ_AT_ONCE)
    private var task: Job? = null
    private var filesTask: Job? = null
    private var source: Connected? = null

    val offersReview
        get() = GIT_BRANCH_REVIEW in machine.connection?.features.orEmpty()

    val offersTurns
        get() = machine.connection?.features?.contains(GIT_TURN_CHANGES) == true

    var reviewingTurn by mutableStateOf(false)
        private set

    var choosingTurn by mutableStateOf(false)
        private set

    var review by mutableStateOf<TurnChanges?>(null)
        private set

    var requestedTurn by mutableStateOf<Long?>(null)
        private set

    var fromAnswer = false
        private set

    var openTurn: Long? = null

    var reported by mutableStateOf(emptyList<TimelineItem>())
        private set

    val offersCommits
        get() = offersReview || GIT_COMMITS in machine.connection?.features.orEmpty()

    var comparison by mutableStateOf(GitComparison())
        private set

    var resolved by mutableStateOf<String?>(null)
        private set

    var againstBase by mutableStateOf(false)
        private set

    var details by mutableStateOf<CommitDetails?>(null)
        private set

    val unborn
        get() = againstBase && status?.repository?.head == null

    fun chooseBase(choice: GitComparison) {
        comparison = choice
        resolved = null
        page = null
        browse(base = againstBase)
    }

    var history by mutableStateOf(false)
        private set

    var page by mutableStateOf<BranchCommits?>(null)
        private set

    var selected by mutableStateOf<BranchCommit?>(null)
        private set

    var commitFiles by mutableStateOf<List<GitEntry>?>(null)
        private set

    var moreFiles by mutableStateOf(false)
        private set

    var historyFailure by mutableStateOf<String?>(null)
        private set

    var readingHistory by mutableStateOf(false)
        private set

    private var historyTask: Job? = null
    private var historyStale = false
    private var retryMore = false

    val entries
        get() = if (history) commitFiles.orEmpty() else status?.repository?.entries.orEmpty()

    private fun resetFiles() {
        comments.clearSelection()
        comments.save()
        filesTask?.cancel()
        files.clear()
        reported = emptyList()
        failures.clear()
        folds.clear()
        current.clear()
        reads++
    }

    fun leaveHistory(restore: Boolean = true) {
        if (!history) return
        historyTask?.cancel()
        history = false
        againstBase = false
        details = null
        reviewingTurn = false
        choosingTurn = false
        review = null
        fromAnswer = false
        requestedTurn = null
        moreFiles = false
        selected = null
        page = null
        commitFiles = null
        resetFiles()
        if (restore) status?.let { show(it) }
    }

    fun reviewTurn(turn: Long? = null, choose: Boolean = false, answer: Boolean = false) {
        val connection = source ?: return
        if (!offersTurns) return
        historyTask?.cancel()
        resetFiles()
        history = true
        selected = null
        page = null
        commitFiles = null
        historyFailure = null
        readingHistory = true
        reviewingTurn = true
        againstBase = false
        details = null
        choosingTurn = choose
        requestedTurn = turn
        fromAnswer = answer
        review = null
        moreFiles = false
        historyTask =
            machine.scope.launch {
                var wanted = turn
                while (isActive) {
                    val result = machine.actions.turnChanges(connection, session, wanted)
                    if (!isActive || connection !== machine.connection) return@launch
                    readingHistory = false
                    when (result) {
                        is SessionResult.Failure -> {
                            historyFailure = result.displayMessage()
                            return@launch
                        }
                        is SessionResult.Success -> {
                            val saved = result.value
                            // A turn after a restart is saved at the notice before its message.
                            val notice = wanted?.minus(1)
                            if (
                                wanted == turn &&
                                    saved.selected == null &&
                                    saved.turns.any { it.turn == notice }
                            ) {
                                wanted = notice
                                requestedTurn = notice
                                readingHistory = true
                                continue
                            }
                            review = saved
                            if (choose) return@launch
                            if (saved.state == "unavailable") readReported(connection, saved)
                            if (saved.state == "ready") {
                                moreFiles = saved.more
                                commitFiles =
                                    saved.files.map {
                                        GitEntry(
                                            GitEntryKind.CHANGED,
                                            it.path,
                                            submodule = false,
                                            unstaged = it.change,
                                        )
                                    }
                                readFiles()
                            }
                            if (saved.state != "pending" || !watched) return@launch
                            delay(1000)
                        }
                    }
                }
            }
    }

    private suspend fun readReported(connection: Connected, saved: TurnChanges) {
        val start = saved.selected ?: return
        var before = saved.turns.lastOrNull { it.turn > start }?.turn
        val edits = mutableListOf<TimelineItem>()
        while (true) {
            val result = machine.actions.timelinePage(connection, session, before)
            if (review !== saved || connection !== machine.connection) return
            when (result) {
                is SessionResult.Failure -> {
                    historyFailure = result.displayMessage()
                    return
                }
                is SessionResult.Success -> {
                    val page = result.value
                    page.items.filterTo(edits) { it.seq >= start && it.edit != null }
                    val first = page.items.firstOrNull()?.seq ?: break
                    if (!page.older || first <= start || first == before) break
                    before = first
                }
            }
        }
        reported = edits.sortedBy { it.seq }
    }

    fun browse(commit: BranchCommit? = null, more: Boolean = false, base: Boolean = false) {
        val connection = source ?: return
        if (!offersCommits || base && !offersReview) return
        if (reviewingTurn) leaveHistory(restore = false)
        historyTask?.cancel()
        resetFiles()
        history = true
        againstBase = base
        details = null
        if (base) page = null
        selected = commit
        commitFiles = null
        val returningToList = commit == null && page != null && !more && historyFailure == null
        readingHistory = false
        if (returningToList && !historyStale) return
        readHistory(connection, more)
    }

    private fun readHistory(connection: Connected, more: Boolean) {
        val commit = selected
        val base = againstBase
        historyFailure = null
        if (unborn) {
            readingHistory = false
            val repository = status?.repository ?: return
            commitFiles = repository.entries
            moreFiles = !repository.complete || repository.truncated
            readFiles()
            return
        }
        readingHistory = true
        historyTask =
            machine.scope.launch {
                if (commit == null && !base) {
                    readCommits(connection, more)
                } else {
                    val result =
                        machine.actions.branchChanges(
                            connection,
                            session,
                            commit?.id,
                            comparison.takeIf { base },
                            details = commit != null && offersReview,
                        )
                    ensureActive()
                    if (source !== connection) return@launch
                    when (result) {
                        is SessionResult.Failure -> historyFailure = result.displayMessage()
                        is SessionResult.Success -> {
                            val changed = result.value
                            if (base) resolved = changed.base
                            details = changed.details
                            moreFiles = changed.more
                            commitFiles =
                                changed.files.map { file ->
                                    GitEntry(
                                        GitEntryKind.CHANGED,
                                        file.path,
                                        submodule = false,
                                        unstaged = file.change,
                                        oldPath = file.oldPath,
                                    )
                                }
                            readFiles()
                        }
                    }
                }
                readingHistory = false
            }
    }

    fun retryHistory() {
        if (reviewingTurn) reviewTurn(requestedTurn, choosingTurn, fromAnswer)
        else browse(selected, more = retryMore, base = againstBase)
    }

    private fun refreshCount(before: BranchCommits?, next: BranchCommits): Int {
        if (before == null || !next.more || before.base != next.base) return 0
        val old = before.commits
        val overlap = next.commits.indexOfFirst { it.id == old.firstOrNull()?.id }
        if (overlap < 0) return 0
        val shared = next.commits.size - overlap
        if (
            shared > old.size ||
                (0 until shared).any { next.commits[overlap + it].id != old[it].id }
        )
            return 0
        return old.size + overlap
    }

    private suspend fun readCommits(connection: Connected, more: Boolean) {
        retryMore = more
        var current = if (more) page else null
        var target = 0
        do {
            val old = current?.commits.orEmpty()
            val result =
                machine.actions.commits(
                    connection,
                    session,
                    old.size,
                    comparison.takeIf { offersReview },
                )
            currentCoroutineContext().ensureActive()
            if (source !== connection) return
            val next =
                when (result) {
                    is SessionResult.Failure -> {
                        historyFailure = result.displayMessage()
                        return
                    }
                    is SessionResult.Success -> result.value
                }
            if (current == null) target = refreshCount(page, next)
            current =
                if (old.isEmpty()) next
                else next.copy(commits = (old + next.commits).distinctBy { it.id })
            if (current.commits.size == old.size) break
        } while (current.more && current.commits.size < target)
        historyFailure = null
        page = current
        resolved = current.base
        historyStale = false
    }

    /** Whether every file is read on its own, instead of when its heading shows. */
    val readsAll
        get() = reviewingTurn || entries.size <= MOST_READ_AHEAD

    /** The lines of all files, or null while some are not counted. */
    val total by derivedStateOf {
        val repository = status?.repository
        val shown = entries.filter { it.sides.isNotEmpty() }
        val whole =
            if (reviewingTurn) true
            else if (history) !moreFiles
            else repository != null && repository.complete && !repository.truncated
        if (!whole || shown.isEmpty() || shown.any { it.path !in current || it.path in failures })
            null
        else
            shown
                .mapNotNull { files[it.path]?.count }
                .fold(LineCounts(0, 0)) { sum, file ->
                    LineCounts(sum.added + file.added, sum.removed + file.removed)
                }
    }

    fun matches(path: String, place: LinePlace): Boolean? {
        if (history || place.origin != null || path !in current || path in failures) return null
        return files[path]?.selectedRows(place)?.isNotEmpty()
    }

    fun folded(path: String) =
        folds[path]
            ?: (seen(path) ||
                when (machine.changesStart()) {
                    "open" -> false
                    "folded" -> true
                    else -> (files[path]?.lines ?: 0) > MOST_OPEN_LINES
                })

    /** Whether the person marked the file as seen and it did not change since. */
    private fun mark(path: String) =
        review?.selected?.let { "turn $it\n$path" }
            ?: when {
                againstBase -> "base $comparison\n$path"
                else -> selected?.let { "${it.id}\n$path" } ?: path
            }

    fun seen(path: String) =
        path !in failures && mark(path) in machine.seen.on(machine.machineId, session)

    fun see(path: String, seen: Boolean) {
        val stamp = files[path]?.stamp ?: return
        folds.remove(path)
        machine.seen.keep(machine.machineId, session, mark(path), stamp.takeIf { seen })
    }

    private fun forgetChanged(path: String, stamp: String?) {
        val mark = machine.seen.on(machine.machineId, session)[mark(path)] ?: return
        if (mark != stamp) machine.seen.keep(machine.machineId, session, mark(path), null)
    }

    fun fold(path: String, folded: Boolean) {
        folds[path] = folded
    }

    fun foldAll(folded: Boolean) {
        for (entry in entries) folds[entry.path] = folded
    }

    val allFolded
        get() = entries.all { folded(it.path) }

    fun observe(active: Boolean, connection: Connected?) {
        watched = active && showing
        if (connection !== source) {
            val resume = reviewingTurn && (connection == null || offersTurns)
            if (resume) historyTask?.cancel() else leaveHistory(restore = false)
            source = connection
            task?.cancel()
            filesTask?.cancel()
            loading = false
            if (active && connection != null) {
                if (resume) retryHistory()
                load()
            }
        } else if (active && connection != null && status == null && !loading) load()
        if (active && connection != null && offersTurns) {
            openTurn?.let {
                openTurn = null
                reviewTurn(it, answer = true)
            }
            if (review?.state == "pending" && historyTask?.isActive != true) retryHistory()
        } else if (!active && reviewingTurn && review?.state == "pending") historyTask?.cancel()
        work.writeWanted()
    }

    fun load() = loadStatus(null)

    fun moreChanges() {
        if (!loading && status?.next != null) loadStatus(status)
    }

    private fun GitStatus.needsMore(entries: List<GitEntry> = repository?.entries.orEmpty()) =
        next != null &&
            (work.needsAllPages ||
                entries.count { it.staged != null } < (repository?.counts?.staged ?: 0L))

    private fun loadStatus(previous: GitStatus?) {
        val connection = source ?: return
        task?.cancel()
        loading = true
        failure = null
        if (showing && !history && openTurn == null) work.wantMessage()
        task =
            machine.scope.launch {
                var read = previous
                val entries = previous?.repository?.entries.orEmpty().toMutableList()
                do {
                    val result = machine.actions.gitStatus(connection, session, read?.next)
                    if (machine.connection !== connection) return@launch
                    if (result is SessionResult.Failure) {
                        loading = false
                        failure = result.displayMessage()
                        return@launch
                    }
                    val page = (result as SessionResult.Success).value
                    val before = read?.repository
                    val now = page.repository
                    if (
                        before != null &&
                            now != null &&
                            (before.root != now.root ||
                                before.head != now.head ||
                                before.index != now.index)
                    ) {
                        load()
                        return@launch
                    }
                    if (now != null) entries.addAll(now.entries)
                    val more = page.next != read?.next && page.needsMore(entries)
                    read = page
                } while (more)
                loading = false
                val repo = read.repository
                val more = previous != null && previous === status
                if (repo == null || entries.size == repo.entries.size) show(read, more)
                else {
                    val merged = repo.copy(entries = entries)
                    show(read.copy(repository = merged), more)
                }
            }
    }

    private fun show(page: GitStatus, more: Boolean = false) {
        val read = page.byPath()
        status = read
        if (history) {
            if (reviewingTurn) {
                if (requestedTurn == null && !readingHistory) retryHistory()
                return
            }
            historyStale = true
            val connection = source ?: return
            if (selected == null) {
                historyTask?.cancel()
                readHistory(connection, more = false)
            }
            return
        }
        work.accept(read.repository, more)
        readFiles()
    }

    private fun readFiles() {
        filesTask?.cancel()
        val paths = entries.readablePaths()
        files.keys.retainAll(paths)
        failures.keys.retainAll(paths)
        current.clear()
        reads++
        if (showing && readsAll)
            filesTask = machine.scope.launch { for (entry in entries) launch { read(entry) } }
    }

    /** Shows the status that came with a change, or reads it again when none did. */
    fun take(read: GitStatus?) {
        if (read == null) return load()
        if (read.needsMore()) return loadStatus(read)
        task?.cancel()
        loading = false
        failure = null
        show(read)
    }

    /** Reads what changed in [entry], once for each status. Cancelling gives up its turn. */
    suspend fun read(entry: GitEntry) {
        val connection = source ?: return
        val at = reads
        if (entry.sides.isEmpty() || entry.path in current) return
        reading.withPermit {
            if (at != reads || entry.path in current) return
            val sides = mutableListOf<Pair<GitSide, ForgeDiff>>()
            var failed: String? = null
            val commit = selected?.id
            val turn = review?.selected
            val base = comparison.takeIf { againstBase && !unborn }
            val requested =
                when {
                    commit != null || turn != null -> listOf(GitSide.COMMIT)
                    base != null -> listOf(GitSide.BASE)
                    else -> entry.sides
                }
            for (side in requested) {
                val old =
                    entry.oldPath.takeIf {
                        side == GitSide.STAGED && entry.staged == "renamed" ||
                            side == GitSide.BASE ||
                            side == GitSide.COMMIT
                    }
                val result =
                    if (turn != null)
                        machine.actions.turnDiff(connection, session, turn, entry.path)
                    else
                        machine.actions.gitDiff(
                            connection,
                            session,
                            entry.path,
                            side,
                            old,
                            commit,
                            base,
                        )
                when (result) {
                    is SessionResult.Failure -> failed = result.displayMessage()
                    is SessionResult.Success -> sides += side to result.value
                }
                if (failed != null) break
            }
            val change = OpenedChange(entry, sides, pictures.stamp(), commit, base)
            val file =
                if (failed == null) withContext(machine.worker) { reviewed(change) } else null
            if (at != reads || machine.connection !== connection) return
            if (file != null) {
                forgetChanged(entry.path, file.stamp)
                files[entry.path] = file
                failures.remove(entry.path)
            }
            if (failed != null) failures[entry.path] = failed
            current[entry.path] = Unit
        }
    }

    fun readAgain(entry: GitEntry) {
        if (current.remove(entry.path) == null) return
        machine.scope.launch { read(entry) }
    }

    /** What changed in the session's working folder, by path. */
    val marks by derivedStateOf {
        val folder = status?.folder?.trimEnd('/').orEmpty()
        val repository = status?.repository
        val root = repository?.root?.trimEnd('/')
        if (repository == null || folder != root && !folder.startsWith("$root/")) emptyMap()
        else {
            val inside =
                folder.removePrefix(root.orEmpty()).trim('/').let {
                    if (it.isEmpty()) "" else "$it/"
                }
            repository.entries
                .filter { it.path.startsWith(inside) }
                .associate {
                    it.path.removePrefix(inside) to if (it.isNew) FileMark.NEW else FileMark.CHANGED
                }
        }
    }

    private companion object {
        const val READ_AT_ONCE = 4
        const val MOST_READ_AHEAD = 50
        const val MOST_OPEN_LINES = 1000
    }
}
