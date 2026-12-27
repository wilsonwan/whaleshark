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

internal data class SearchedComputer(
    val id: String,
    val name: String,
    val sessions: MachineSessions,
    val connection: Connected,
    val project: String?,
)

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

private typealias Question = Pair<SearchedComputer, Part>

/** What the connected computers find beyond the sessions that the phone already has. */
@Stable
internal class WordSearch {
    private val answers = mutableStateMapOf<Pair<String, Part>, Found>()
    private var waiting by mutableStateOf(emptyList<Question>())
    private var late by mutableStateOf(false)
    private var answered by mutableStateOf("")

    /** Whether every computer has answered for [words]. */
    fun done(words: String) = words == answered

    /** What is missing from the answers, for the person to read. */
    val notes: List<String>
        get() {
            fun on(names: List<String>) = names.distinct().joinToString()
            val slow = if (late) waiting.map { it.first.name } else emptyList()
            val asked = names.filter { (id) -> id in shownIds }
            val failed = asked.filter { (id) ->
                Part.entries.any { answers[id to it]?.failed == true }
            }
            val reading = asked.filter { (id) -> answers[id to Part.INSIDE]?.complete == false }
            return listOfNotNull(
                slow.ifEmpty { null }?.let { "Searching on ${on(it)}…" },
                failed
                    .ifEmpty { null }
                    ?.let { "Could not search everything on ${on(it.values.toList())}" },
                reading
                    .ifEmpty { null }
                    ?.let {
                        "Older conversations on ${on(it.values.toList())} are still being read"
                    },
            )
        }

    private var names by mutableStateOf(emptyMap<String, String>())
    private val shownIds
        get() = answers.keys.mapTo(HashSet()) { it.first }

    /**
     * Asks each of the [computers] by itself, so that a slow one holds up no other. What was found
     * for earlier words stays until the new answer comes, or until it takes long.
     */
    suspend fun look(words: String, computers: List<SearchedComputer>) {
        late = false
        waiting = emptyList()
        names = computers.associate { it.id to it.name }
        answers.keys.retainAll { it.first in names }
        if (words.isEmpty()) {
            answers.clear()
            for (computer in computers) computer.sessions.archives.hold(emptyList())
        }
        if (words.isEmpty() || computers.isEmpty()) {
            answered = words
            return
        }
        delay(typing)
        waiting = computers.flatMap { computer ->
            Part.entries
                .filter {
                    it != Part.INSIDE || CONVERSATION_SEARCH in computer.connection.features
                }
                .map { computer to it }
        }
        coroutineScope {
            val clock = launch {
                delay(slow)
                late = true
                for ((computer, part) in waiting) answers.remove(computer.id to part)
            }
            for (question in waiting) launch {
                val directory = question.first.sessions.link.directory.snapshot
                val revisions = directory.map {
                    val archive =
                        if (question.second == Part.ARCHIVED) it.reset to it.archiveRevision
                        else null
                    it.deletionRevision to archive
                }
                var revision = revisions.first()
                var found = question.update(words)
                waiting -= question
                if (waiting.isEmpty()) {
                    clock.cancel()
                    answered = words
                }
                while (true) {
                    if (!found.complete) delay(retry)
                    val next = revisions.first { !found.complete || it != revision }
                    found = question.update(words, found.takeIf { next.first == revision.first })
                    revision = next
                }
            }
        }
    }

    private suspend fun Question.update(words: String, previous: Found? = null): Found {
        val (computer, part) = this
        val actions = computer.sessions.actions
        var found =
            when (part) {
                Part.ARCHIVED -> computer.searchArchive(words)
                Part.INSIDE ->
                    actions
                        .searchConversations(
                            computer.connection,
                            words,
                            computer.project.takeIf {
                                PROJECT_CONVERSATION_SEARCH in computer.connection.features
                            },
                        )
                        .found {
                            Found(it.sessions, it.places, complete = it.complete)
                        }
            }
        if (found.failed && previous != null) {
            if (part == Part.INSIDE) return previous
            found = previous.copy(failed = true)
        }
        answers[computer.id to part] = found
        computer.hold()
        return found
    }

    private suspend fun SearchedComputer.searchArchive(words: String): Found {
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

    private fun SearchedComputer.hold() {
        val archived = sessions(id).values.filter { it.archived }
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

    private fun sessions(id: String) =
        Part.entries
            .flatMap { answers[id to it]?.sessions.orEmpty() }
            .sortedBy { it.seq }
            .associateBy { it.id }

    /** The archived sessions with the words in their title, the last active first. */
    fun archived(sources: List<HomeSource>, filter: HomeFilter): List<HomeRow> =
        sources
            .flatMap { source ->
                answers[source.id to Part.ARCHIVED]?.sessions.orEmpty().mapNotNull {
                    source.row(it, filter)?.takeIf { row -> row.row.session.archivedAt != null }
                }
            }
            .sortedByDescending { it.row.session.lastActivity }

    /** The places inside conversations, the newest first. */
    fun inside(sources: List<HomeSource>, filter: HomeFilter): List<InsideRow> =
        sources
            .flatMap { source ->
                val sessions = sessions(source.id)
                answers[source.id to Part.INSIDE]?.places.orEmpty().mapNotNull { place ->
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
    val search = remember(filter) { WordSearch() }
    val computers = sources.mapNotNull { source ->
        val connection = source.connected ?: return@mapNotNull null
        SearchedComputer(
            source.id,
            source.name,
            source.sessions ?: return@mapNotNull null,
            connection,
            filter.project?.places?.get(source.id),
        )
    }
    LaunchedEffect(search, words, computers) { search.look(words, computers) }
    return search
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
