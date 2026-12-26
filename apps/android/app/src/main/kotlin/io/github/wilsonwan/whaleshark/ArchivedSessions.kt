package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

private val newest =
    compareByDescending<Entity> { (it.data as EntityData.Session).archivedAt }
        .thenByDescending { it.id }

private fun Entity.place() = (data as? EntityData.Session)?.archivedAt?.let { ArchivePlace(it, id) }

internal class ArchivedSessions(private val machine: MachineSessions) {
    val list = androidx.compose.foundation.lazy.LazyListState()
    private val directory = machine.link.directory
    private val snapshot
        get() = directory.snapshot.value

    private var reset = snapshot.reset
    private var source = machine.connection
    private var revision = snapshot.archiveRevision
    private var sequence = snapshot.cursor?.seq ?: 0
    private var generation = 0L
    private var requested = false
    private var emptyPages = 0
    private var next: ArchivePlace? = null
    private var before: ArchivePlace? = null
    private var backwards = false

    private data class PageStart(val first: ArchivePlace, val before: ArchivePlace?)

    private val starts = ArrayDeque<PageStart>()
    private var visible = emptyList<String>()
    private var ids by mutableStateOf(emptyList<String>())
    var showing by mutableStateOf(false)
        private set

    var text by mutableStateOf("")
        private set

    val query
        get() = archiveQuery(text)

    var loading by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var more by mutableStateOf(false)
        private set

    var newer by mutableStateOf(false)
        private set

    var paused by mutableStateOf(false)
        private set

    private var selected: String? = null
    private var getting = false
    private var selectionVersion = 0L
    var lookupFailure by mutableStateOf<String?>(null)
        private set

    var missing by mutableStateOf<String?>(null)
        private set

    fun rows(directory: DirectorySnapshot) =
        ids.mapNotNull { directory.session(it)?.let(directory::sessionRow) }
            .filter { it.session.archivedAt != null && it.owner == null }

    fun open() {
        showing = true
        restart()
    }

    fun close() {
        showing = false
        text = ""
        restart()
    }

    fun edit(value: String) {
        if (!fitsArchiveQuery(value)) return
        val old = query
        text = value
        if (query != old) restart()
    }

    private fun restart() {
        generation++
        list.requestScrollToItem(0)
        ids = emptyList()
        visible = emptyList()
        starts.clear()
        newer = false
        more = false
        next = null
        emptyPages = 0
        request(null, false)
    }

    fun viewport(keys: List<String>) {
        visible = keys
        protect()
    }

    private var found = emptyList<String>()

    /** Keeps the archived sessions that a search found in the directory. */
    fun hold(ids: List<String>) {
        found = ids
        protect()
    }

    private fun protect(extra: List<String> = emptyList()) {
        directory.retainArchives(listOfNotNull(machine.selected.value) + visible + extra + found)
    }

    fun observe() {
        val current = snapshot
        val id = machine.selected.value
        val resetChanged = reset != current.reset
        val changed = resetChanged || source !== machine.connection
        val refresh = revision != current.archiveRevision
        revision = current.archiveRevision
        reset = current.reset
        source = machine.connection
        if (changed || selected != id) selectionVersion++
        if (changed || selected != id || id != null && current.session(id) != null) {
            selected = id
            missing = null
            lookupFailure = null
        }
        protect()
        if (showing && (resetChanged || changed && source != null || refresh && query != null))
            restart()
        else if (showing && current.cursor?.seq != sequence) {
            val live =
                if (query == null)
                    current.entities.values
                        .filter {
                            it.data is EntityData.Session &&
                                it.seq > sequence &&
                                it.seq <= (current.cursor?.seq ?: 0)
                        }
                        .map { it.id }
                else emptyList()
            resumeBeforeGap(current, ids)
            update(ids + live)
        }
        sequence = current.cursor?.seq ?: 0
        lookup()
    }

    private fun resumeBeforeGap(current: DirectorySnapshot, previous: List<String>) {
        val deleted =
            current.entities.values.firstNotNullOfOrNull {
                (it.data as? EntityData.Machine)?.deletedSession
            }
        val released = previous.indexOfFirst { it != deleted && current.session(it) == null }
        if (released < 0) return
        next =
            previous.subList(0, released).asReversed().firstNotNullOfOrNull {
                current.session(it)?.place()
            }
        more = true
    }

    private fun update(candidates: List<String>) {
        val current = snapshot
        val rows =
            candidates
                .distinct()
                .mapNotNull(current::session)
                .filter { (it.data as? EntityData.Session)?.archivedAt != null }
                .filter { current.ownerOf(it.id) == null }
                .sortedWith(newest)
        ids = rows.map { it.id }
    }

    fun retryLookup() {
        lookupFailure = null
        lookup()
    }

    private fun lookup() {
        val id = selected ?: return
        val connection = source ?: return
        if (getting || lookupFailure != null || missing == id || snapshot.session(id) != null)
            return
        val version = selectionVersion
        val at = reset
        getting = true
        machine.scope.launch {
            val result = machine.actions.get(connection, listOf(id))
            getting = false
            if (
                version == selectionVersion &&
                    id == machine.selected.value &&
                    connection === machine.connection &&
                    at == snapshot.reset
            ) {
                when (result) {
                    is SessionResult.Failure ->
                        if (snapshot.session(id) == null) lookupFailure = result.message
                    is SessionResult.Success -> {
                        val reply = result.value
                        val entity = reply.sessions.singleOrNull()
                        when {
                            reply.epoch != snapshot.cursor?.epoch ->
                                lookupFailure = "Could not refresh the session."
                            entity?.id == id && reply.missing.isEmpty() -> {
                                directory.mergeSessions(reply.epoch, at, reply.sessions)
                                if (snapshot.session(id) == null)
                                    lookupFailure = "Could not refresh the session."
                            }
                            snapshot.session(id) != null -> Unit
                            reply.sessions.isEmpty() && reply.missing == listOf(id) -> missing = id
                            else -> lookupFailure = "Could not refresh the session."
                        }
                    }
                }
            }
            observe()
        }
    }

    fun older() {
        if (more && !loading && failure == null) request(next, false)
    }

    fun newer() {
        if (!newer || loading || failure != null) return
        val current = snapshot
        val first = ids.firstNotNullOfOrNull { id ->
            if (id == selected) null else current.session(id)?.place()
        }
        val previous =
            starts
                .filter { (place, _) ->
                    val row = current.session(place.id)
                    (row == null || row.place() != null) &&
                        (first == null ||
                            place.at > first.at ||
                            place.at == first.at && place.id > first.id)
                }
                .minWithOrNull(compareBy<PageStart> { it.first.at }.thenBy { it.first.id })
        if (previous == null) restart() else request(previous.before, true)
    }

    fun retry() = request(before, backwards)

    private fun request(place: ArchivePlace?, reverse: Boolean) {
        before = place
        backwards = reverse
        requested = showing
        failure = null
        paused = false
        pump()
    }

    private fun pump(retrying: Boolean = false) {
        val connection = machine.connection ?: return
        if (!requested || loading || !showing || snapshot.cursor == null) return
        requested = false
        loading = true
        val version = generation
        val at = reset
        val cursor = before
        val search = query
        machine.scope.launch {
            val result = machine.actions.archived(connection, cursor, search)
            loading = false
            if (
                version == generation &&
                    connection === machine.connection &&
                    at == snapshot.reset &&
                    (search == null || revision == snapshot.archiveRevision)
            ) {
                when (result) {
                    is SessionResult.Failure -> failure = result.message
                    is SessionResult.Success -> {
                        val page = result.value
                        if (page.epoch != snapshot.cursor?.epoch)
                            failure = "Could not load archived sessions."
                        else if (!install(page) && at == snapshot.reset) {
                            if (retrying) failure = "Could not refresh archived sessions."
                            else {
                                requested = true
                                pump(retrying = true)
                                return@launch
                            }
                        }
                    }
                }
            }
            pump()
        }
    }

    private fun install(page: ArchivedPage): Boolean {
        val incoming = page.sessions.map { it.id }
        val old = ids
        protect(incoming + if (backwards) old else old.asReversed())
        val merged = directory.mergeSessions(page.epoch, reset, page.sessions)
        protect()
        if (!merged) return false
        update(old + incoming)
        val current = snapshot
        if (backwards) {
            resumeBeforeGap(current, old)
            newer = before != null
        } else {
            if (old.any { current.session(it) == null }) newer = true
            next = page.next
            more = next != null
            page.sessions
                .firstNotNullOfOrNull { it.place() }
                ?.let {
                    starts.add(PageStart(it, before))
                    if (starts.size > 20) starts.removeFirst()
                }
        }
        emptyPages = if (ids.none { it !in old } && more && !backwards) emptyPages + 1 else 0
        if (emptyPages >= 5) {
            paused = true
            emptyPages = 0
        } else if (emptyPages > 0) older()
        return true
    }
}
