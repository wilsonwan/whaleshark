package io.github.wilsonwan.whaleshark

import android.content.Context
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import io.github.wilsonwan.whaleshark.protocol.LibraryEntry
import io.github.wilsonwan.whaleshark.protocol.LibraryThread
import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val COPIED_BYTES = 4L * 1024 * 1024
private val texts =
    setOf(LibraryKind.TEXT, LibraryKind.TABLE, LibraryKind.PAGE, LibraryKind.DRAWING)

/** An entry as a list of what a Bundle takes, so that an open file is there after the app ended. */
private fun LibraryEntry.saved(): List<Any?> =
    listOf(
        id,
        kind,
        path,
        size,
        version,
        mediaType,
        firstLine,
        pinned,
        origin,
        thread?.id,
        thread?.title,
        session,
        createdAt,
        removedAt,
        replacedBy,
    )

private fun entryOf(saved: List<Any?>): LibraryEntry {
    val thread = (saved[9] as String?)?.let { LibraryThread(it, saved[10] as String) }
    return LibraryEntry(
        saved[0] as String,
        saved[1] as String,
        saved[2] as String,
        saved[3] as Long,
        saved[4] as String?,
        saved[5] as String?,
        saved[6] as String,
        saved[7] as Boolean,
        saved[8] as String,
        thread,
        saved[11] as String?,
        saved[12] as Long,
        saved[13] as Long?,
        saved[14] as String?,
    )
}

private val entrySaver =
    Saver<LibraryEntry?, ArrayList<Any?>>({ it?.let { entry -> ArrayList(entry.saved()) } }) {
        entryOf(it)
    }

/** What is open over a page of a project's files. */
@Stable
internal class LibraryOpening {
    var file by mutableStateOf<LibraryEntry?>(null)
    var details by mutableStateOf<LibraryEntry?>(null)

    /** The thread whose files are listed. */
    var thread by mutableStateOf<LibraryThread?>(null)
    var removed by mutableStateOf(false)

    fun close() {
        file = null
        details = null
        thread = null
        removed = false
    }

    companion object {
        val saver =
            listSaver<LibraryOpening, Any?>({
                listOf(
                    it.file?.let { entry -> ArrayList(entry.saved()) },
                    it.details?.let { entry -> ArrayList(entry.saved()) },
                    it.thread?.id,
                    it.thread?.title,
                    it.removed,
                )
            }) {
                LibraryOpening().apply {
                    file = (it[0] as List<Any?>?)?.let(::entryOf)
                    details = (it[1] as List<Any?>?)?.let(::entryOf)
                    thread = (it[2] as String?)?.let { id -> LibraryThread(id, it[3] as String) }
                    removed = it[4] as Boolean
                }
            }
    }
}

/** What is being done with one file, or why it [failed]. */
internal class LibraryWork(val words: String, val failed: Boolean = false, val job: Job? = null)

/** What the rows and the open files of one project share. */
@Stable
internal class LibraryHost(
    val sessions: MachineSessions,
    val desk: LibraryDesk,
    val opening: LibraryOpening,
    var context: Context,
) {
    /** The session of the coordinator. */
    var coordinator by mutableStateOf<String?>(null)
    var archived by mutableStateOf(false)
    var connected by mutableStateOf(false)
    var now by mutableLongStateOf(0L)

    /** What opens a thread by its id, or null while it has no session here. */
    var toThread: (String) -> (() -> Unit)? = { null }
    var enter: (String) -> Unit = {}
    var saveAs: (LibraryEntry) -> Unit = {}

    private val works = mutableStateMapOf<String, LibraryWork>()

    fun who(entry: LibraryEntry) = whoAdded(entry, coordinator)

    fun work(entry: LibraryEntry) = works[entry.id]

    /** Stops what is being done with a file, or puts away why it failed. */
    fun stop(entry: LibraryEntry) {
        works.remove(entry.id)?.job?.cancel()
    }

    fun open(entry: LibraryEntry) {
        if (entry.folder) enter(entry.path) else opening.file = entry
    }

    private fun start(entry: LibraryEntry, words: String, work: suspend () -> String?) {
        stop(entry)
        val job =
            sessions.scope.launch(start = CoroutineStart.LAZY) {
                val problem = work()
                if (problem == null) works.remove(entry.id)
                else works[entry.id] = LibraryWork(problem, failed = true)
            }
        works[entry.id] = LibraryWork(words, job = job)
        job.start()
    }

    /** Does [use] with the whole file. */
    private fun read(entry: LibraryEntry, words: String, use: suspend (ByteArray) -> String?) =
        start(entry, words) {
            when (val read = sessions.library.whole(desk, entry)) {
                is SessionResult.Failure -> read.message
                is SessionResult.Success -> use(read.value)
            }
        }

    private suspend fun folder() = (context.applicationContext as WhalesharkApp).captures.await()

    private fun type(entry: LibraryEntry): String {
        val ending = nameOf(entry.path).substringAfterLast('.', "").lowercase()
        return entry.mediaType
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ending)
            ?: "application/octet-stream"
    }

    fun share(entry: LibraryEntry) =
        read(entry, "Reading…") {
            context.shareFile(folder(), nameOf(entry.path), type(entry), it)
        }

    fun openElsewhere(entry: LibraryEntry) =
        read(entry, "Reading…") {
            context.openFile(folder(), nameOf(entry.path), type(entry), it)
        }

    fun copy(entry: LibraryEntry) =
        read(entry, "Copying…") { data ->
            if (entry.kindShown == LibraryKind.PICTURE)
                context.copyPicture(nameOf(entry.path), PictureFile(data, type(entry)))
            else
                when (val text = withContext(sessions.worker) { textOf(data) }) {
                    null -> "This file is not text that can be copied."
                    else ->
                        if (context.copyText(text)) null
                        else "This phone could not copy so much text."
                }
        }

    fun save(entry: LibraryEntry, to: Uri) =
        start(entry, "Saving…") {
            val resolver = context.applicationContext.contentResolver
            val parts = parts(entry)
            val saved =
                withContext(Dispatchers.IO) {
                    fun discard() {
                        resolver.delete(to, null, null)
                    }
                    if (parts != null)
                        parts.saveDocument({ resolver.openOutputStream(to) }, ::discard)
                    else {
                        try {
                            discard()
                        } catch (_: RuntimeException) {}
                        false
                    }
                }
            "The file could not be saved.".takeUnless { saved }
        }

    private suspend fun parts(entry: LibraryEntry): MediaParts? {
        val connection = sessions.connection ?: return null
        suspend fun page(at: Long, length: Int) =
            (desk.page(connection, entry, at, length) as? SessionResult.Success)?.value
        return page(0, MEDIA_PAGE_BYTES)?.let { MediaParts(it, ::page) }
    }

    /** All that can be done with an entry. */
    fun entries(entry: LibraryEntry): List<MenuEntry> {
        val file = !entry.folder
        val here = entry.removedAt == null
        val able = connected && !archived
        val copies =
            entry.kindShown == LibraryKind.PICTURE ||
                entry.kindShown in texts && entry.size <= COPIED_BYTES
        return listOfNotNull(
            MenuEntry("Download", LineIcons.download, tag = "library-download") { saveAs(entry) }
                .takeIf { file },
            MenuEntry("Share", LineIcons.share2, tag = "library-share") { share(entry) }
                .takeIf { file },
            MenuEntry("Open in another app", LineIcons.arrowUpRight, tag = "library-elsewhere") {
                    openElsewhere(entry)
                }
                .takeIf { file },
            MenuEntry("Copy", LineIcons.copy, tag = "library-copy") { copy(entry) }
                .takeIf { file && copies },
            MenuEntry("Details", LineIcons.info, tag = "library-details") {
                opening.details = entry
            },
            MenuEntry(
                    if (entry.pinned) "Unpin" else "Pin",
                    LineIcons.pin,
                    enabled = able,
                    tag = "library-pin",
                ) {
                    desk.pin(entry, !entry.pinned)
                }
                .takeIf { here },
            MenuEntry(
                    "Remove",
                    LineIcons.trash,
                    divided = true,
                    enabled = able,
                    alert = true,
                    tag = "library-remove",
                ) {
                    desk.remove(entry)
                    if (opening.file?.id == entry.id) opening.file = null
                }
                .takeIf { here },
        )
    }
}

/** The text in [data], or null when it is not UTF-8. */
internal fun textOf(data: ByteArray): String? =
    try {
        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data)).toString()
    } catch (_: CharacterCodingException) {
        null
    }

/** The [open] of a thread gives what opens its session, or null while there is none. */
@Composable
internal fun rememberLibraryHost(
    sessions: MachineSessions,
    id: String,
    coordinator: String?,
    archived: Boolean,
    now: Long,
    open: (String) -> (() -> Unit)?,
): LibraryHost {
    val context = LocalContext.current
    val opening = rememberSaveable(sessions, id, saver = LibraryOpening.saver) { LibraryOpening() }
    val host =
        remember(sessions, id, opening) {
            LibraryHost(sessions, sessions.library.desk(id), opening, context)
        }
    var saving by rememberSaveable(stateSaver = entrySaver) { mutableStateOf<LibraryEntry?>(null) }
    val save =
        rememberLauncherForActivityResult(CreateDocument("application/octet-stream")) { uri ->
            val entry = saving
            saving = null
            if (uri != null && entry != null) host.save(entry, uri)
        }
    val connected = sessions.pictures.connection != null
    SideEffect {
        host.context = context
        host.coordinator = coordinator
        host.archived = archived
        host.connected = connected
        host.now = now
        host.toThread = { thread ->
            open(thread)?.let {
                {
                    opening.close()
                    it()
                }
            }
        }
        host.saveAs = { entry ->
            saving = entry
            save.launch(nameOf(entry.path))
        }
    }
    return host
}
