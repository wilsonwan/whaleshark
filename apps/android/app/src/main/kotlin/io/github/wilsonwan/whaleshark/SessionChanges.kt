package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ForgeDiff
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.GitStatus
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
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

internal val GitEntry.isNew
    get() = kind == GitEntryKind.UNTRACKED || staged == "added"

/** The session's changes since its last commit, as Git sees them. */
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
        source = null
        status = null
        failure = null
        showing = left?.changes ?: machine.filesShowChanges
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

    private val entries
        get() = status?.repository?.entries.orEmpty()

    /** Whether every file is read on its own, instead of when its heading shows. */
    val readsAll
        get() = entries.size <= MOST_READ_AHEAD

    /** The lines of all files, or null while some are not counted. */
    val total by derivedStateOf {
        val repository = status?.repository
        val shown = entries.filter { it.sides.isNotEmpty() }
        val whole = repository != null && repository.complete && !repository.truncated
        if (!whole || shown.isEmpty() || shown.any { it.path !in current || it.path in failures })
            null
        else
            shown
                .mapNotNull { files[it.path]?.count }
                .fold(LineCounts(0, 0)) { sum, file ->
                    LineCounts(sum.added + file.added, sum.removed + file.removed)
                }
    }

    fun folded(path: String) =
        folds[path] ?: (seen(path) || (files[path]?.lines ?: 0) > MOST_OPEN_LINES)

    /** Whether the person marked the file as seen and it did not change since. */
    fun seen(path: String) = path in machine.seen.on(machine.machineId, session)

    fun see(path: String, seen: Boolean) {
        val stamp = files[path]?.stamp ?: return
        folds.remove(path)
        machine.seen.keep(machine.machineId, session, path, stamp.takeIf { seen })
    }

    private fun forgetChanged(path: String, stamp: String?) {
        val mark = machine.seen.on(machine.machineId, session)[path] ?: return
        if (mark != stamp) machine.seen.keep(machine.machineId, session, path, null)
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
            source = connection
            task?.cancel()
            filesTask?.cancel()
            loading = false
            if (active && connection != null) load()
        } else if (active && connection != null && status == null && !loading) load()
        work.writeWanted()
    }

    fun load() {
        val connection = source ?: return
        task?.cancel()
        loading = true
        failure = null
        if (showing) work.wantMessage()
        task =
            machine.scope.launch {
                val result = machine.actions.gitStatus(connection, session)
                if (machine.connection !== connection) return@launch
                loading = false
                when (result) {
                    is SessionResult.Failure -> failure = result.displayMessage()
                    is SessionResult.Success -> show(result.value)
                }
            }
    }

    private fun show(read: GitStatus) {
        filesTask?.cancel()
        status = read
        val paths = entries.map { it.path }.toSet()
        files.keys.retainAll(paths)
        failures.clear()
        current.clear()
        reads++
        work.accept(read.repository)
        if (showing && readsAll)
            filesTask = machine.scope.launch { for (entry in entries) launch { read(entry) } }
    }

    /** Shows the status that came with a change, or reads it again when none did. */
    fun take(read: GitStatus?) {
        if (read == null) return load()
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
            for (side in entry.sides) {
                val old = entry.oldPath.takeIf { side == GitSide.STAGED }
                val result = machine.actions.gitDiff(connection, session, entry.path, side, old)
                when (result) {
                    is SessionResult.Failure -> failed = result.displayMessage()
                    is SessionResult.Success -> sides += side to result.value
                }
                if (failed != null) break
            }
            val change = OpenedChange(entry, sides, pictures.stamp())
            val file =
                if (failed == null) withContext(machine.worker) { reviewed(change) } else null
            if (at != reads || machine.connection !== connection) return
            if (file != null) {
                forgetChanged(entry.path, file.stamp)
                files[entry.path] = file
            }
            if (failed != null) failures[entry.path] = failed
            current[entry.path] = Unit
        }
    }

    fun readAgain(entry: GitEntry) {
        failures.remove(entry.path)
        current.remove(entry.path)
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
