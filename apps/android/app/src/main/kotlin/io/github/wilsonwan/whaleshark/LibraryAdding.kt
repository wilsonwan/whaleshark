package io.github.wilsonwan.whaleshark

import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.LibraryLimits
import io.github.wilsonwan.whaleshark.protocol.LibraryRoom
import io.github.wilsonwan.whaleshark.protocol.MissionLibrary
import io.github.wilsonwan.whaleshark.protocol.isLeftOutOfLibrary
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.IOException
import java.io.InputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal typealias OpenFile = () -> InputStream

private const val ASK_AGAIN_MS = 1000L
private const val MOST_LOST_ANSWERS = 3

/** What the person chose, with what cannot even be offered to the check. */
internal class LibraryChosen(
    val picks: List<LibraryPick<OpenFile>>,
    val refused: List<LibraryRefusal> = emptyList(),
    val fromFolder: Boolean = false,
    /** The name of the chosen folder. */
    val folder: String = "",
    /** How many files and folders in it [isLeftOutOfLibrary] left out. */
    val leftOut: Int = 0,
)

/** A file on its way into a project. */
internal class AddingFile(
    val path: String,
    val size: Long,
    val replace: Boolean,
    val fromFolder: Boolean,
    val open: OpenFile,
    /** The upload, once the server has it. */
    var attachment: String? = null,
)

internal enum class AddingHelp {
    TRY_AGAIN,
    REPLACE,
}

/** A file that was not added. The [reason] names one without a [file]. */
internal class AddingFailure(
    val reason: String,
    val file: AddingFile? = null,
    val help: AddingHelp? = null,
    /** How many of the chosen files it is about. */
    val files: Int = 1,
)

/** Some of the chosen files have the paths of others. */
internal class AddingQuestion(val chosen: LibraryChosen, val choice: LibraryChoice<OpenFile>) {
    val all
        get() = choice.ready.size

    val others
        get() = all > choice.taken.size

    fun picks(replace: Boolean) =
        if (replace) choice.ready else choice.ready.filter { it.path !in choice.taken }
}

/** The files that go into one project, one after the other, while the app runs. */
@Stable
internal class LibraryAdding(
    private val machine: MachineSessions,
    private val desk: LibraryDesk,
) {
    private val waiting = ArrayDeque<AddingFile>()
    private var job: Job? = null
    private var look: Job? = null

    /** Null while nothing is on its way. */
    var current by mutableStateOf<AddingFile?>(null)
        private set

    var position by mutableIntStateOf(0)
        private set

    var total by mutableIntStateOf(0)
        private set

    private var bytes by mutableLongStateOf(0L)
    private var behind by mutableLongStateOf(0L)
    private var sent by mutableLongStateOf(0L)

    /** How much of all bytes is done, from 0 to 1. */
    val share
        get() = if (bytes == 0L) 0f else ((behind + sent).toFloat() / bytes).coerceIn(0f, 1f)

    /** Whether it waits for the connection. */
    var paused by mutableStateOf(false)
        private set

    /** Whether a chosen folder is being looked through. */
    var looking by mutableStateOf(false)
        private set

    val failures = mutableStateListOf<AddingFailure>()

    var question by mutableStateOf<AddingQuestion?>(null)
        private set

    /** What a screen reader says next. */
    var said by mutableStateOf("")
        private set

    fun spoken() {
        said = ""
    }

    /** How many of [total] are there. */
    var added by mutableIntStateOf(0)
        private set

    /** How many files the person chose since nothing was on its way and no failure was left. */
    var offered by mutableIntStateOf(0)
        private set

    val left
        get() = waiting.size + if (current == null) 0 else 1

    private fun fail(failure: AddingFailure) {
        failures += failure
        said =
            failure.file?.let { "${nameOf(it.path)} was not added. ${failure.reason}" }
                ?: failure.reason
    }

    /** Files from the form of a new project, where only a copy has a folder above it. */
    fun give(picks: List<LibraryPick<OpenFile>>) {
        offered = picks.size
        choose { LibraryChosen(picks, fromFolder = picks.any { '/' in it.path }) }
    }

    /** Looks at what was chosen with [read], and offers it. */
    fun choose(read: suspend (LibraryRoom) -> LibraryChosen) {
        if (looking || question != null) return
        looking = true
        look =
            machine.scope.launch {
                val close = if (desk.limits == null) machine.library.open(desk.id) else null
                try {
                    val limits = snapshotFlow { desk.limits }.filterNotNull().first()
                    offer(read(limits), limits)
                } finally {
                    close?.invoke()
                    looking = false
                }
            }
    }

    private fun places() =
        desk.shelf?.entries.orEmpty().map { it.place() } +
            (waiting + listOfNotNull(current)).map { LibraryPlace(it.path, it.size, false) }

    private fun offer(chosen: LibraryChosen, limits: LibraryRoom) {
        if (left == 0 && failures.isEmpty()) offered = 0
        if (machine.closing()) return refuse(CLOSING, chosen.picks.size)
        if (chosen.picks.isEmpty() && chosen.refused.isEmpty())
            return refuse("“${chosen.folder}” has no files that can be added.", 0)
        val choice = checkChoice(chosen.picks, places(), limits)
        (chosen.refused + choice.refused).forEach { refuse(it.reason, 1) }
        val problem = roomProblem(choice.ready, places(), limits)
        when {
            choice.ready.isEmpty() -> Unit
            problem != null -> refuse(problem, choice.ready.size)
            choice.taken.isEmpty() -> begin(choice.ready, emptySet(), chosen.fromFolder)
            else -> question = AddingQuestion(chosen, choice)
        }
    }

    private fun refuse(reason: String, files: Int) {
        offered += files
        fail(AddingFailure(reason, files = files))
    }

    fun cancelQuestion() {
        question = null
    }

    fun answer(replace: Boolean) {
        val asked = question ?: return
        question = null
        val picks = asked.picks(replace)
        val problem = desk.limits?.let { roomProblem(picks, places(), it) }
        if (problem != null) refuse(problem, picks.size)
        else if (picks.isNotEmpty()) begin(picks, asked.choice.taken, asked.chosen.fromFolder)
    }

    private fun begin(
        picks: List<LibraryPick<OpenFile>>,
        taken: Set<String>,
        fromFolder: Boolean,
    ) {
        offered += picks.size
        enqueue(
            picks.map {
                val copied = fromFolder && '/' in it.path
                AddingFile(it.path, it.size ?: 0, it.path in taken, copied, it.source)
            }
        )
    }

    private fun enqueue(files: List<AddingFile>) {
        waiting += files
        total += files.size
        bytes += files.sumOf { it.size }
        said =
            if (files.size == 1) "Adding ${nameOf(files.first().path)}"
            else "Adding ${files.size} files"
        note()
        if (job == null) job = machine.scope.launch { work() }
    }

    fun dismiss(failure: AddingFailure) {
        failures -= failure
    }

    /** Puts away those that the page only counts. */
    fun dismissAll() = failures.clear()

    fun help(failure: AddingFailure) {
        val file = failure.file ?: return
        val replace = file.replace || failure.help == AddingHelp.REPLACE
        failures -= failure
        enqueue(
            listOf(
                AddingFile(
                    file.path,
                    file.size,
                    replace,
                    file.fromFolder,
                    file.open,
                    file.attachment,
                )
            )
        )
    }

    /** Leaves out what is not added yet. */
    fun stop() {
        look?.cancel()
        if (job == null) return
        job?.cancel()
        waiting.clear()
        said =
            "Stopped. $added of ${filesCounted(total.toLong())} ${if (added == 1) "was" else "were"} added."
        rest()
    }

    private fun rest() {
        job = null
        current = null
        paused = false
        total = 0
        position = 0
        bytes = 0
        behind = 0
        sent = 0
        added = 0
        note()
    }

    private fun note() = machine.library.kept.note(machine.machineId, desk.id, left)

    private suspend fun work() {
        while (true) {
            val file = waiting.removeFirstOrNull() ?: break
            current = file
            position++
            val failure = send(file)
            behind += file.size
            sent = 0
            if (failure == null) added++ else fail(failure)
            current = null
            note()
        }
        said =
            if (added == total) "Added ${filesCounted(added.toLong())}"
            else "Added $added of ${filesCounted(total.toLong())}"
        rest()
    }

    private suspend fun connected(): Connected {
        machine.connection?.let {
            return it
        }
        paused = true
        return machine.link.state.filterIsInstance<Connected>().first().also { paused = false }
    }

    private suspend fun upload(connection: Connected, file: AddingFile): SessionResult.Failure? {
        machine.uploads++
        try {
            val name = nameOf(file.path)
            val result =
                machine.actions.upload(connection, name, file.size, file.open, asFile = true) {
                    sent = it
                }
            if (result is SessionResult.Success) file.attachment = result.value.id
            return result as? SessionResult.Failure
        } finally {
            machine.uploads--
        }
    }

    private suspend fun add(
        connection: Connected,
        file: AddingFile,
        attachment: String,
    ): SessionResult.Failure? {
        val call = MissionLibrary.add(desk.id, attachment, file.path, file.replace, file.fromFolder)
        return when (val result = machine.actions.missions(connection, call)) {
            is SessionResult.Failure -> result
            is SessionResult.Success -> {
                result.value?.let(desk::take)
                null
            }
        }
    }

    private suspend fun send(file: AddingFile): AddingFailure? {
        var lost = 0
        var uploadedAgain = false
        while (true) {
            val connection = connected()
            val attachment = file.attachment
            val failure =
                if (attachment == null) upload(connection, file)
                else add(connection, file, attachment) ?: return null
            when {
                failure == null -> Unit
                machine.connection !== connection -> Unit
                failure.replyLost && ++lost < MOST_LOST_ANSWERS -> delay(ASK_AGAIN_MS)
                attachment != null && failure.code == "not_found" && !uploadedAgain -> {
                    uploadedAgain = true
                    file.attachment = null
                }
                else -> return AddingFailure(failure.message, file, failure.help(file))
            }
            if (file.attachment == null) sent = 0
        }
    }

    private fun SessionResult.Failure.help(file: AddingFile) =
        when (code) {
            "conflict" -> AddingHelp.REPLACE.takeUnless { file.replace }
            "session_archived",
            "not_found" -> null
            else -> AddingHelp.TRY_AGAIN
        }
}

/** How many files Android left out when it ended the app, by connection and project. */
internal class KeptAdding(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("library-adding", scope, context, io)
    private var before by mutableStateOf(emptyMap<String, Int>())

    suspend fun load() {
        before =
            store
                .read { file ->
                    file.all.entries
                        .mapNotNull { (key, count) -> (count as? Int)?.let { key to it } }
                        .toMap()
                }
                .orEmpty()
    }

    private fun key(machine: String, project: String) = "$machine\n$project"

    fun left(machine: String, project: String) = before[key(machine, project)] ?: 0

    fun note(machine: String, project: String, count: Int) {
        val key = key(machine, project)
        store.save { if (count > 0) putInt(key, count) else remove(key) }
    }

    fun dismiss(machine: String, project: String, running: Int) {
        before = before - key(machine, project)
        note(machine, project, running)
    }

    fun forget(machine: String) {
        val gone = before.keys.filter { it.startsWith(key(machine, "")) }
        before = before - gone.toSet()
        store.save { gone.forEach(::remove) }
    }
}

private fun unreadable(kind: String, name: String = ""): LibraryRefusal {
    val what = if (name.isEmpty()) "The $kind" else "The $kind “$name”"
    return LibraryRefusal(name, "$what could not be read. Choose it again.")
}

private inline fun <T> fromProvider(read: () -> T): T? =
    try {
        read()
    } catch (_: IOException) {
        null
    } catch (stopped: CancellationException) {
        throw stopped
    } catch (_: RuntimeException) {
        null
    }

/** Files of another app, for the [folder] of a project. */
internal suspend fun readFiles(context: Context, uris: List<Uri>, folder: String): LibraryChosen =
    withContext(Dispatchers.IO) {
        val refused = mutableListOf<LibraryRefusal>()
        val picks = uris.mapNotNull { uri ->
            ensureActive()
            var name = ""
            fromProvider {
                if (!ofAnotherApp(context, uri)) throw IOException()
                var size: Long? = null
                val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
                context.contentResolver.query(uri, columns, null, null, null)?.use {
                    if (it.moveToFirst()) {
                        name = it.text(OpenableColumns.DISPLAY_NAME).orEmpty()
                        size = it.number(OpenableColumns.SIZE)
                    }
                }
                if (name.isEmpty()) throw IOException()
                if ('/' in name) {
                    refused += LibraryRefusal(name, "“$name” has a name that cannot be used here.")
                    return@mapNotNull null
                }
                LibraryPick<OpenFile>(within(folder, name), size) { context.stream(uri) }
            }
                ?: run {
                    refused += unreadable("file", name)
                    null
                }
        }
        LibraryChosen(picks, refused)
    }

private fun Context.stream(uri: Uri): InputStream =
    contentResolver.openInputStream(uri) ?: throw IOException()

private fun ofAnotherApp(context: Context, uri: Uri): Boolean {
    val provider = uri.authority?.substringAfterLast('@')
    return uri.scheme == "content" &&
        !provider.isNullOrBlank() &&
        !provider.startsWith("${context.packageName}.", ignoreCase = true)
}

private fun Cursor.text(column: String) =
    getColumnIndex(column).takeIf { it >= 0 }?.let(::getString)

private fun Cursor.number(column: String) =
    getColumnIndex(column)
        .takeIf { it >= 0 && getType(it) == Cursor.FIELD_TYPE_INTEGER }
        ?.let(::getLong)

/** All files of a chosen folder with what [isLeftOutOfLibrary] keeps, for [folder] in a project. */
internal suspend fun readFolder(context: Context, tree: Uri, folder: String): LibraryChosen =
    withContext(Dispatchers.IO) {
        fromProvider {
            if (!ofAnotherApp(context, tree)) throw IOException()
            val root = DocumentsContract.getTreeDocumentId(tree)
            val name = context.nameOf(DocumentsContract.buildDocumentUriUsingTree(tree, root))
            if ('/' in name)
                return@withContext LibraryChosen(
                    emptyList(),
                    listOf(LibraryRefusal(name, "“$name” has a name that cannot be used here.")),
                    fromFolder = true,
                )
            val refused = mutableListOf<LibraryRefusal>()
            val picks = mutableListOf<LibraryPick<OpenFile>>()
            var leftOut = 0
            val folders = ArrayDeque(listOf(root to name))
            while (folders.isNotEmpty()) {
                ensureActive()
                val (id, path) = folders.removeFirst()
                val children = fromProvider { context.children(tree, id) }
                if (children == null) {
                    refused += unreadable("folder", path)
                    continue
                }
                for (child in children) {
                    ensureActive()
                    val below = "$path/${child.name}"
                    when {
                        isLeftOutOfLibrary(below) -> leftOut++
                        '/' in child.name ->
                            refused +=
                                LibraryRefusal(
                                    child.name,
                                    "“${child.name}” has a name that cannot be used here.",
                                )
                        child.folder &&
                            within(folder, below).split('/').size >= LibraryLimits.DEPTH ->
                            refused +=
                                LibraryRefusal(
                                    child.name,
                                    "“${child.name}” is in too many folders, so it was left out.",
                                )
                        child.folder -> folders += child.id to below
                        else -> {
                            val uri = DocumentsContract.buildDocumentUriUsingTree(tree, child.id)
                            picks +=
                                LibraryPick<OpenFile>(within(folder, below), child.size) {
                                    context.stream(uri)
                                }
                        }
                    }
                }
            }
            LibraryChosen(picks, refused, fromFolder = true, name, leftOut)
        } ?: LibraryChosen(emptyList(), listOf(unreadable("folder")), fromFolder = true)
    }

private class Child(val id: String, val name: String, val folder: Boolean, val size: Long?)

private fun Context.nameOf(document: Uri): String =
    contentResolver.query(document, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.text(Document.COLUMN_DISPLAY_NAME) else null
    } ?: throw IOException()

private fun Context.children(tree: Uri, folder: String): List<Child> {
    val columns =
        arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
        )
    val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder)
    val rows = contentResolver.query(uri, columns, null, null, null) ?: throw IOException()
    return rows.use {
        buildList {
            while (it.moveToNext()) {
                val id = it.text(Document.COLUMN_DOCUMENT_ID) ?: continue
                val name = it.text(Document.COLUMN_DISPLAY_NAME)?.ifEmpty { null } ?: continue
                val type = it.text(Document.COLUMN_MIME_TYPE)
                val isFolder = type == Document.MIME_TYPE_DIR
                add(Child(id, name, isFolder, it.number(Document.COLUMN_SIZE)))
            }
        }
    }
}
