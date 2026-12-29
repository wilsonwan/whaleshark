package io.github.wilsonwan.whaleshark

import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.lifecycle.compose.LifecycleStartEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.LibraryEntry
import io.github.wilsonwan.whaleshark.protocol.LibraryRoom
import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.protocol.MediaPage
import io.github.wilsonwan.whaleshark.protocol.MediaSource
import io.github.wilsonwan.whaleshark.protocol.MissionLibrary
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** The shortest time from one read of a project's files to the next. */
private const val READ_EVERY_MS = 2000L
private const val OPENED_BYTES = 32 * 1024 * 1024
private const val SMALL_PICTURES = 500
private const val SMALL_AT_ONCE = 2
private const val SMALL_BYTES = 5L * 1024 * 1024
private const val SMALL_BYTES_COSTLY = 512L * 1024
private const val FILE_CHANGED = "This file has changed. Close it and open it again."
internal const val NEEDS_CONNECTION = "This needs the connection to the computer."

private fun SessionResult.Failure.libraryMessage() =
    if (code == "changed") FILE_CHANGED else message

/** What was just removed, so that it can come back at once. */
internal class LibraryGone(
    val desk: LibraryDesk,
    val entry: LibraryEntry,
    val hidden: List<LibraryEntry>,
    /** Why it did not come back, or null. */
    val failure: String? = null,
) {
    val order = nextDone()

    val text: String
        get() {
            val name = "“${nameOf(entry.path)}”"
            val files = hidden.count { !it.folder }.toLong()
            return when {
                failure != null -> "$name was not brought back. $failure"
                entry.folder && files > 0 -> "Removed $name with ${filesCounted(files)}"
                else -> "Removed $name"
            }
        }
}

/** The files of one project as last read, and what the person does with them. */
@Stable
internal class LibraryDesk(private val machine: MachineSessions, val id: String) {
    /** Null until it was read. */
    var shelf by mutableStateOf<LibraryShelf?>(null)
        private set

    var limits by mutableStateOf<LibraryRoom?>(null)
        private set

    /** Why the files could not be read. */
    var failure by mutableStateOf<String?>(null)
        private set

    /** Why the last thing the person did had no effect. */
    var problem by mutableStateOf<String?>(null)

    val adding = LibraryAdding(machine, this)

    private var pages by mutableIntStateOf(0)

    /** Whether the page of the files is on the screen, which says itself how far the adding is. */
    val shown
        get() = pages > 0

    /** Notes that the page of the files is there until the returned function is called. */
    fun shows(): () -> Unit {
        pages++
        return { pages-- }
    }

    private var source: Pair<Connected, Long>? = null
    private var reading = false
    private var rest: Job? = null

    /** What calls gave back while a read was on its way, whose answer may be older. */
    private val meanwhile = mutableListOf<LibraryEntry>()
    private var emptiedAt: Long? = null

    /** Takes over that the project has no file left since [changedAt]. */
    fun empty(changedAt: Long) {
        if (reading || emptiedAt == changedAt) return
        emptiedAt = changedAt
        show(shelf?.entries?.filter { it.folder } ?: return)
    }

    fun observe(changedAt: Long, connection: Connected) {
        val current = connection to changedAt
        if (source == current || reading || rest?.isActive == true) return
        read(current)
    }

    fun retry() {
        val connection = machine.connection ?: return
        if (reading) return
        rest?.cancel()
        read(connection to (source?.second ?: 0))
    }

    private fun read(from: Pair<Connected, Long>) {
        val connection = from.first
        source = from
        reading = true
        failure = null
        meanwhile.clear()
        rest =
            machine.scope.launch {
                delay(READ_EVERY_MS)
                rest = null
                machine.library.observe()
            }
        machine.scope.launch {
            when (val result = machine.actions.missions(connection, MissionLibrary.list(id))) {
                is SessionResult.Success -> {
                    limits = result.value.limits
                    show(meanwhile.fold(result.value.entries, ::taken))
                }
                is SessionResult.Failure ->
                    if (machine.connection === connection) failure = result.libraryMessage()
            }
            reading = false
            machine.library.observe()
        }
    }

    private fun show(entries: List<LibraryEntry>) {
        val before = shelf?.entries
        val next = keepSame(before.orEmpty(), entries)
        if (before == null || next !== before) shelf = LibraryShelf(next)
    }

    fun take(entry: LibraryEntry) {
        if (reading) meanwhile += entry
        show(taken(shelf?.entries ?: return, entry))
    }

    /** Does what [call] says and takes over the entry that it gives back. */
    suspend fun act(call: SessionCall<LibraryEntry>): SessionResult<LibraryEntry> {
        val connection = machine.connection ?: return SessionResult.Failure(NEEDS_CONNECTION)
        return machine.actions.missions(connection, call).also {
            if (it is SessionResult.Success) take(it.value)
        }
    }

    private fun start(call: SessionCall<LibraryEntry>, done: (LibraryEntry) -> Unit = {}) {
        problem = null
        machine.scope.launch {
            when (val result = act(call)) {
                is SessionResult.Success -> done(result.value)
                is SessionResult.Failure -> problem = result.libraryMessage()
            }
        }
    }

    fun pin(entry: LibraryEntry, pinned: Boolean) = start(MissionLibrary.pin(id, entry.id, pinned))

    fun remove(entry: LibraryEntry) {
        val inside =
            if (!entry.folder) emptyList()
            else shelf?.entries.orEmpty().filter { it.path.startsWith("${entry.path}/") }
        start(MissionLibrary.remove(id, entry.id)) {
            machine.library.gone = LibraryGone(this, entry, inside)
        }
    }

    fun undo(gone: LibraryGone) {
        machine.library.gone = null
        machine.scope.launch {
            when (val result = act(MissionLibrary.bringBack(id, gone.entry.id))) {
                is SessionResult.Success ->
                    gone.hidden
                        .filter { shelf?.byPath?.containsKey(it.path) == false }
                        .forEach(::take)
                is SessionResult.Failure ->
                    machine.library.gone =
                        LibraryGone(this@LibraryDesk, gone.entry, emptyList(), result.message)
            }
        }
    }

    fun mediaSource(entry: LibraryEntry) = MediaSource.Kept(id, entry.id)

    suspend fun page(
        connection: Connected,
        entry: LibraryEntry,
        at: Long,
        length: Int,
    ): SessionResult<MediaPage> =
        when (
            val result =
                machine.actions.media(connection, mediaSource(entry), at, length, entry.version)
        ) {
            is SessionResult.Failure -> SessionResult.Failure(result.libraryMessage(), result.code)
            is SessionResult.Success -> result
        }

    /** The first [most] bytes of a file. */
    suspend fun bytes(entry: LibraryEntry, most: Long = entry.size): SessionResult<ByteArray> {
        val connection = machine.connection ?: return SessionResult.Failure(NEEDS_CONNECTION)
        val size = minOf(most, entry.size).toInt()
        val data = ByteArray(size)
        var at = 0
        while (at < size) {
            val length = minOf(MEDIA_PAGE_BYTES, size - at)
            when (val page = page(connection, entry, at.toLong(), length)) {
                is SessionResult.Failure -> return page
                is SessionResult.Success -> {
                    val part = page.value
                    if (part.size != entry.size || part.data.size != length)
                        return SessionResult.Failure(FILE_CHANGED)
                    part.data.copyInto(data, at)
                }
            }
            at += length
        }
        return SessionResult.Success(data)
    }
}

/** The files of the projects of one connection, which are gone when the app ends. */
@Stable
internal class LibraryBook(private val machine: MachineSessions) {
    private val desks = mutableMapOf<String, LibraryDesk>()
    private val viewers = mutableMapOf<String, Int>()

    /** What was removed last, while it can still be undone in one step. */
    var gone by mutableStateOf<LibraryGone?>(null)

    /** How many open sheets show what was removed themselves. */
    var sheets by mutableIntStateOf(0)

    var kept = KeptAdding()

    fun desk(id: String) = desks.getOrPut(id) { LibraryDesk(machine, id) }

    fun state(id: String) =
        (machine.link.directory.snapshot.value.entities[EntityKey("mission", id)]?.data
                as? EntityData.Mission)
            ?.library

    /** Keeps the files of the project [id] read until the returned function is called. */
    fun open(id: String): () -> Unit {
        viewers.merge(id, 1, Int::plus)
        observe()
        return { viewers.compute(id) { _, count -> count?.minus(1)?.takeIf { it > 0 } } }
    }

    /** Adds the files [picks] to the project [id], which was just made. */
    fun give(id: String, picks: List<LibraryPick<OpenFile>>) {
        if (picks.isEmpty()) return
        val desk = desk(id)
        val close = open(id)
        desk.adding.choose { LibraryChosen(picks, fromFolder = picks.any { '/' in it.path }) }
        machine.scope.launch {
            snapshotFlow { desk.limits }.filterNotNull().first()
            close()
        }
    }

    fun observe() {
        for ((id, desk) in desks) state(id)?.let { if (it.files == 0L) desk.empty(it.changedAt) }
        val connection = machine.connection ?: return
        for (id in viewers.keys.toList()) state(id)?.let {
            desk(id).observe(it.changedAt, connection)
        }
    }

    private val opened =
        object : LruCache<String, ByteArray>(OPENED_BYTES) {
            override fun sizeOf(key: String, value: ByteArray) = value.size.coerceAtLeast(1)
        }

    private val LibraryEntry.key
        get() = "$id\n$version"

    fun opened(entry: LibraryEntry): ByteArray? = opened[entry.key]

    /** A whole file, which stays in memory while there is room. */
    suspend fun whole(desk: LibraryDesk, entry: LibraryEntry): SessionResult<ByteArray> {
        opened(entry)?.let {
            return SessionResult.Success(it)
        }
        return desk.bytes(entry).also {
            if (it is SessionResult.Success) opened.put(entry.key, it.value)
        }
    }

    private class Small(val image: ImageBitmap?)

    private val small = LruCache<String, Small>(SMALL_PICTURES)
    private val gate = Semaphore(SMALL_AT_ONCE)

    fun smallNow(entry: LibraryEntry): ImageBitmap? = small[entry.key]?.image

    /** The picture of a row, or null when it has none or cannot be read now. */
    suspend fun small(desk: LibraryDesk, entry: LibraryEntry, room: PictureRoom): ImageBitmap? {
        if (entry.mediaType !in drawnTypes) return null
        val most = if (machine.costly.first()) SMALL_BYTES_COSTLY else SMALL_BYTES
        if (entry.size > most) return null
        return gate.withPermit {
            small[entry.key]?.let {
                return it.image
            }
            val data =
                opened(entry) ?: (desk.bytes(entry) as? SessionResult.Success)?.value ?: return null
            val drawn = withContext(machine.worker) { decodePicture(data, room) }
            drawn?.bitmap?.asImageBitmap().also { small.put(entry.key, Small(it)) }
        }
    }
}

/** Keeps the files of a project read while this is on the screen and [needed]. */
@Composable
internal fun KeepLibrary(sessions: MachineSessions?, id: String, needed: Boolean) {
    if (sessions == null || !needed) return
    LifecycleStartEffect(sessions, id) {
        val close = sessions.library.open(id)
        onStopOrDispose { close() }
    }
}
