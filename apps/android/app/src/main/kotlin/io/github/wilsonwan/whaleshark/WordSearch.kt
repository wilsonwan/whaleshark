package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

private val typing = 250.milliseconds
private val slow = 800.milliseconds
private val retry = 2.seconds

/** A place in a conversation where the words are. */
internal data class InsideRow(val home: HomeRow, val place: FoundPlace) {
    val key
        get() = "inside/${home.key}"
}

private enum class Part {
    ARCHIVED,
    INSIDE,
}

private data class Found(
    val sessions: List<Entity> = emptyList(),
    val places: List<FoundPlace> = emptyList(),
    val failed: Boolean = false,
    val complete: Boolean = true,
)

@Stable
internal class SearchedComputer(
    val id: String,
    val name: String,
    private val sessions: MachineSessions,
    private val connection: Connected,
    private val project: String?,
) {
    private val answers = mutableStateMapOf<Part, Found>()
    var answered by mutableStateOf("")
        private set

    var late by mutableStateOf(false)
        private set

    val failed
        get() = answers.values.any { it.failed }

    val reading
        get() = answers[Part.INSIDE]?.complete == false

    val archived
        get() = answers[Part.ARCHIVED]?.sessions.orEmpty()

    val places
        get() = answers[Part.INSIDE]?.places.orEmpty()

    suspend fun look(words: String) {
        answered = ""
        late = false
        delay(typing)
        val waiting =
            Part.entries.filterTo(mutableSetOf()) {
                it != Part.INSIDE || CONVERSATION_SEARCH in connection.features
            }
        coroutineScope {
            val clock = launch {
                delay(slow)
                late = true
                for (part in waiting) answers.remove(part)
            }
            for (part in waiting.toList()) launch {
                val directory = sessions.link.directory.snapshot
                val revisions = directory.map {
                    val archive =
                        if (part == Part.ARCHIVED) it.reset to it.archiveRevision else null
                    it.deletionRevision to archive
                }
                var revision = revisions.first()
                var found = part.update(words)
                waiting -= part
                if (waiting.isEmpty()) {
                    clock.cancel()
                    late = false
                    answered = words
                }
                while (true) {
                    if (!found.complete) delay(retry)
                    val next = revisions.first { !found.complete || it != revision }
                    found = part.update(words, found.takeIf { next.first == revision.first })
                    revision = next
                }
            }
        }
    }

    private suspend fun Part.update(words: String, previous: Found? = null): Found {
        var found =
            when (this) {
                Part.ARCHIVED -> searchArchive(words)
                Part.INSIDE ->
                    sessions.actions
                        .searchConversations(
                            connection,
                            words,
                            project.takeIf {
                                PROJECT_CONVERSATION_SEARCH in connection.features
                            },
                        )
                        .found {
                            Found(it.sessions, it.places, complete = it.complete)
                        }
            }
        if (found.failed && previous != null) {
            if (this == Part.INSIDE) return previous
            found = previous.copy(failed = true)
        }
        answers[this] = found
        hold()
        return found
    }

    private suspend fun searchArchive(words: String): Found {
        val matches = mutableListOf<Entity>()
        var before: ArchivePlace? = null
        do {
            val result = sessions.actions.archived(connection, before, words)
            if (result !is SessionResult.Success) return Found(failed = true)
            val page = result.value
            if (
                page.epoch != sessions.link.directory.snapshot.value.cursor?.epoch ||
                    page.next != null && page.next == before
            )
                return Found(failed = true)
            page.sessions.filterTo(matches) {
                project == null || (it.data as? EntityData.Session)?.project == project
            }
            before = page.next
        } while (before != null && matches.size < ProtocolLimits.MAX_ARCHIVED_PAGE_SESSIONS)
        return Found(matches.take(ProtocolLimits.MAX_ARCHIVED_PAGE_SESSIONS))
    }

    private fun <T> SessionResult<T>.found(read: (T) -> Found) =
        when (this) {
            is SessionResult.Success -> read(value)
            is SessionResult.Failure -> Found(failed = true)
        }

    private fun hold() {
        val archived = matches().values.filter { it.archived }
        sessions.archives.hold(archived.map { it.id })
        val directory = sessions.link.directory
        val snapshot = directory.snapshot.value
        val epoch = snapshot.cursor?.epoch ?: return
        for (some in archived.chunked(ProtocolLimits.MAX_GET_SESSIONS)) directory.mergeSessions(
            epoch,
            snapshot.reset,
            some,
        )
    }

    fun matches() =
        Part.entries
            .flatMap { answers[it]?.sessions.orEmpty() }
            .sortedBy { it.seq }
            .associateBy { it.id }
}

/** What the connected computers find beyond the sessions that the phone already has. */
@Stable
internal class WordSearch(computers: List<SearchedComputer>) {
    private val byId = computers.associateBy { it.id }

    fun done(words: String) = byId.values.all { it.answered == words }

    val notes: List<String>
        get() {
            fun names(include: (SearchedComputer) -> Boolean) =
                byId.values
                    .filter(include)
                    .map { it.name }
                    .distinct()
                    .ifEmpty { null }
                    ?.joinToString()
            return listOfNotNull(
                names { it.late }?.let { "Searching on $it…" },
                names { it.failed }?.let { "Could not search everything on $it" },
                names { it.reading }?.let { "Older conversations on $it are still being read" },
            )
        }

    /** The archived sessions with the words in their title, the last active first. */
    fun archived(sources: List<HomeSource>, filter: HomeFilter): List<HomeRow> =
        sources
            .flatMap { source ->
                byId[source.id]?.archived.orEmpty().mapNotNull {
                    source.row(it, filter)?.takeIf { row -> row.row.session.archivedAt != null }
                }
            }
            .sortedByDescending { it.row.session.lastActivity }

    /** The places inside conversations, the newest first. */
    fun inside(sources: List<HomeSource>, filter: HomeFilter): List<InsideRow> =
        sources
            .flatMap { source ->
                val computer = byId[source.id] ?: return@flatMap emptyList()
                val sessions = computer.matches()
                computer.places.mapNotNull { place ->
                    val row = sessions[place.session]?.let { source.row(it, filter) }
                    row?.let { InsideRow(it, place) }
                }
            }
            .sortedByDescending { it.place.time }
}

private val Entity.archived
    get() = (data as? EntityData.Session)?.archivedAt != null

/** The session as the phone knows it now, or null when it is gone or filtered out. */
private fun HomeSource.row(found: Entity, filter: HomeFilter): HomeRow? {
    val entity = directory.session(found.id) ?: found.takeIf { it.archived } ?: return null
    val row = directory.sessionRow(entity) ?: return null
    val project = filter.project?.places?.get(id)
    return HomeRow(id, row).takeIf {
        filter.shows(this) && (project == null || row.session.project == project)
    }
}

/** The words that the computers are asked for: those typed, within what a server takes. */
internal fun searchWords(typed: String): String {
    val words = typed.trim()
    val most = ProtocolLimits.MAX_ARCHIVED_QUERY_LENGTH
    val end =
        if (words.codePointCount(0, words.length) <= most) words.length
        else words.offsetByCodePoints(0, most)
    return archiveQuery(words.substring(0, end)).orEmpty()
}

@Composable
internal fun rememberWordSearch(
    words: String,
    sources: List<HomeSource>,
    filter: HomeFilter,
): WordSearch {
    val computers = sources.mapNotNull { source ->
        if (words.isEmpty()) return@mapNotNull null
        val connection = source.connected ?: return@mapNotNull null
        val sessions = source.sessions ?: return@mapNotNull null
        val project = filter.project?.places?.get(source.id)
        key(source.id, source.name, sessions, connection, project) {
            val computer = remember {
                SearchedComputer(source.id, source.name, sessions, connection, project)
            }
            DisposableEffect(Unit) { onDispose { sessions.archives.hold(emptyList()) } }
            LaunchedEffect(words) { computer.look(words) }
            computer
        }
    }
    return remember(computers) { WordSearch(computers) }
}

@Composable
internal fun SearchNotes(notes: List<String>) {
    for (note in notes) Text(
        note,
        Modifier.padding(PaddingValues(horizontal = 24.dp, vertical = 8.dp))
            .testTag("search-note")
            .semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}
