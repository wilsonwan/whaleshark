package io.github.wilsonwan.whaleshark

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
    val work = GitWork(machine, this)
    val pictures = machine.pictures

    var showing by mutableStateOf(machine.filesShowChanges)

    /** Starts anew for a page that opens. What was typed for a commit stays. */
    fun enter() {
        showing = machine.filesShowChanges
        close()
        source = null
        status = null
        failure = null
        work.leaveForm()
    }

    var status by mutableStateOf<GitStatus?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var loading by mutableStateOf(false)
        private set

    /**
     * By path. A null value is a file whose lines Git does not count, such as a binary one, and a
     * missing one a file not counted yet.
     */
    val counts = mutableStateMapOf<String, LineCounts?>()

    var opened by mutableStateOf<OpenedChange?>(null)
        private set

    var opening by mutableStateOf<GitEntry?>(null)
        private set

    var openFailure by mutableStateOf<String?>(null)
        private set

    /** How many times the status was read. The counts belong to the last one. */
    var reads by mutableIntStateOf(0)
        private set

    private val counting = Semaphore(COUNTED_AT_ONCE)
    private var task: Job? = null
    private var diffTask: Job? = null
    private var source: Connected? = null

    fun observe(active: Boolean, connection: Connected?) {
        if (connection !== source) {
            source = connection
            task?.cancel()
            loading = false
            if (active && connection != null) load()
        } else if (active && connection != null && status == null && !loading) load()
    }

    fun load() {
        val connection = source ?: return
        task?.cancel()
        loading = true
        failure = null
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
        status = read
        counts.clear()
        reads++
        work.accept(read.repository)
    }

    /** Shows the status that came with a change, or reads it again when none did. */
    fun take(read: GitStatus?) {
        if (read == null) return load()
        task?.cancel()
        loading = false
        failure = null
        show(read)
    }

    /** Counts the lines of [entry] for its row. Cancelling gives up its turn. */
    suspend fun count(entry: GitEntry) {
        val connection = source ?: return
        val sides = entry.sides
        if (sides.isEmpty() || entry.path in counts) return
        val reading = reads
        val diffs = counting.withPermit { sides.map { diff(connection, entry, it) } }
        if (reading != reads || machine.connection !== connection) return
        if (diffs.any { it == null }) return
        counts[entry.path] =
            diffs.fold<ForgeDiff?, LineCounts?>(LineCounts(0, 0)) { total, read ->
                val count = read?.count()
                if (total == null || count == null) null
                else LineCounts(total.added + count.added, total.removed + count.removed)
            }
    }

    private suspend fun diff(connection: Connected, entry: GitEntry, side: GitSide): ForgeDiff? {
        val result =
            machine.actions.gitDiff(
                connection,
                session,
                entry.path,
                side,
                entry.oldPath.takeIf { side == GitSide.STAGED },
            )
        return (result as? SessionResult.Success)?.value
    }

    fun open(entry: GitEntry) {
        val connection = source ?: return
        diffTask?.cancel()
        opening = entry
        openFailure = null
        diffTask =
            machine.scope.launch {
                val sides = mutableListOf<Pair<GitSide, ForgeDiff>>()
                for (side in entry.sides) {
                    val result =
                        machine.actions.gitDiff(
                            connection,
                            session,
                            entry.path,
                            side,
                            entry.oldPath.takeIf { side == GitSide.STAGED },
                        )
                    if (opening !== entry) return@launch
                    when (result) {
                        is SessionResult.Failure -> {
                            openFailure = result.displayMessage()
                            return@launch
                        }
                        is SessionResult.Success -> sides += side to result.value
                    }
                }
                opened = OpenedChange(entry, sides, pictures.stamp())
            }
    }

    /** False when no change was open. */
    fun close(): Boolean {
        if (opening == null && opened == null) return false
        diffTask?.cancel()
        opening = null
        opened = null
        openFailure = null
        return true
    }

    /** What the files of [folder], a path in the session's working folder, hold of the changes. */
    fun marks(folder: String): Map<String, FileMark> {
        val current = status ?: return emptyMap()
        val repository = current.repository ?: return emptyMap()
        val root = repository.root.trimEnd('/')
        if (current.folder.trimEnd('/') != root && !current.folder.startsWith("$root/"))
            return emptyMap()
        val inside = current.folder.removePrefix(root).trim('/')
        val marks = mutableMapOf<String, FileMark>()
        for (entry in repository.entries) {
            val path =
                if (inside.isEmpty()) entry.path
                else entry.path.takeIf { it.startsWith("$inside/") }?.removePrefix("$inside/")
            if (path == null) continue
            val rest =
                if (folder.isEmpty()) path
                else path.takeIf { it.startsWith("$folder/") }?.removePrefix("$folder/")
            if (rest == null) continue
            val name = rest.substringBefore('/')
            val mark = if (name == rest && entry.isNew) FileMark.NEW else FileMark.CHANGED
            if (marks[name] != FileMark.CHANGED) marks[name] = mark
        }
        return marks
    }

    private companion object {
        const val COUNTED_AT_ONCE = 4
    }
}
