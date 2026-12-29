package io.github.wilsonwan.whaleshark

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.NameableThread
import io.github.wilsonwan.whaleshark.protocol.NamedThread
import io.github.wilsonwan.whaleshark.protocol.findNames
import io.github.wilsonwan.whaleshark.protocol.nameAmong
import io.github.wilsonwan.whaleshark.protocol.nameWithId
import kotlinx.coroutines.flow.combine

internal const val THREADS_TITLE = "Threads and files"
private const val NOTHING_FITS = "Nothing fits."
private const val MOST_THREADS = 50
private const val LONGEST_TITLE_QUERY = 100

/** A thread that a message in the chat of a project can name. */
internal data class NamedByTitle(
    val thread: NameableThread,
    val state: ThreadState,
    val session: String?,
    val active: Long,
) {
    /** Whether the list has it. One that it does not have can still be named by hand. */
    val isOffered
        get() = session != null && state != ThreadState.ARCHIVED

    val standing
        get() =
            state.group.title.takeIf {
                state == ThreadState.WAITING ||
                    state == ThreadState.WORKING ||
                    state == ThreadState.RESOLVED
            }
}

/** The threads that a message in the chat of the project [mission] can name. */
internal class ThreadsToName(private val machine: MachineSessions, val mission: String) {
    fun all(): List<NamedByTitle> =
        machine.shownDirectory().named(mission, machine.missions.desk(mission).detail)

    /** Whether the project has threads that the directory does not name. */
    fun lacksSome(): Boolean {
        val directory = machine.shownDirectory()
        val total = directory.mission(mission)?.total ?: return false
        return directory.threadsOf(mission).size < total
    }

    fun read(): () -> Unit = machine.missions.open(mission)

    /** Tells of every change that may change [all]. */
    fun changes() =
        combine(
            machine.link.directory.snapshot,
            snapshotFlow { machine.missions.desk(mission).detail },
        ) { _, _ ->
        }
}

private fun DirectorySnapshot.threadsOf(mission: String): Map<String, EntityData.MissionThread> =
    entities.values
        .mapNotNull { entity ->
            (entity.data as? EntityData.MissionThread)
                ?.takeIf { it.mission == mission }
                ?.let { entity.id to it }
        }
        .toMap()

private fun DirectorySnapshot.named(mission: String, detail: MissionDetail?): List<NamedByTitle> {
    val read =
        detail
            ?.let { missionThreads(it, this).threads }
            .orEmpty()
            .map { NamedByTitle(NameableThread(it.id, it.title), it.state, it.own, it.active) }
    val known = read.mapTo(HashSet()) { it.thread.id }
    val listed =
        threadsOf(mission)
            .filterKeys { it !in known }
            .map { (id, thread) ->
                val session = thread.session?.let(::session)?.data as? EntityData.Session
                val active = session?.lastActivity ?: thread.since
                NamedByTitle(
                    NameableThread(id, thread.title),
                    thread.shownState,
                    thread.session,
                    active,
                )
            }
    return read + listed
}

/** The word at the caret that opens the list, when it has spaces as titles have. */
internal fun List<NamedByTitle>.wordIn(value: TextFieldValue): Word? {
    if (!value.selection.collapsed) return null
    val caret = value.selection.start
    val start = value.text.lastIndexOf('@', caret - 1)
    if (start < 0 || start > 0 && !value.text[start - 1].space()) return null
    val query = value.text.substring(start + 1, caret)
    if (query.isEmpty() || query[0].space() || '\n' in query || '\r' in query) return null
    if (query.codePointCount(0, query.length) > LONGEST_TITLE_QUERY) return null
    val needle = query.foldCase()
    if (none { it.isOffered && needle in it.thread.title.foldCase() }) return null
    val threads = map { it.thread }
    val isWhole = threads.any { thread ->
        listOf(thread.title, thread.nameWithId).any {
            query.startsWith(it) && query.getOrNull(it.length)?.space() == true
        }
    }
    return if (isWhole) null else Word(start, caret, query, false)
}

/** How well a title fits: 0 when it begins with the words, 1 when a word in it does, 2 within. */
private fun fit(title: String, needle: String): Int? {
    val text = title.foldCase()
    var at = text.indexOf(needle)
    if (at < 0) return null
    if (at == 0) return 0
    while (at >= 0) {
        if (!Character.isLetterOrDigit(text.codePointBefore(at))) return 1
        at = text.indexOf(needle, at + 1)
    }
    return 2
}

/** The rows for threads, those that fit best first, and of these the last active. */
internal fun List<NamedByTitle>.rows(query: String, now: Long): List<Suggestion> {
    val needle = query.foldCase()
    val threads = map { it.thread }
    return filter { it.isOffered }
        .mapNotNull { one -> fit(one.thread.title, needle)?.let { one to it } }
        .sortedWith(compareBy({ it.second }, { -it.first.active }))
        .take(MOST_THREADS)
        .map { (one) ->
            val name = one.thread.nameAmong(threads)
            val age = if (name == one.thread.title) null else ago(one.active, now)
            Suggestion(
                SuggestionKind.THREAD,
                one.thread.title,
                "@$name ",
                listOfNotNull(one.standing, age).joinToString(" · ").ifEmpty { null },
            )
        }
}

/** The list for a chat with [threads], above the [files] or what is known of them so far. */
internal fun withThreads(threads: List<Suggestion>, files: Suggestions?): Suggestions {
    val rows = threads + files?.rows.orEmpty()
    val isLoading = files?.loading == true
    return Suggestions(
        THREADS_TITLE,
        rows,
        when {
            files?.failure != null -> files.failure
            rows.isEmpty() && !isLoading -> NOTHING_FITS
            else -> null
        },
        incomplete = files?.incomplete == true,
        loading = isLoading,
        failure = files?.failure,
    )
}

/** Reads the project while its list is open and the directory does not name all its threads. */
@Composable
internal fun FollowThreads(input: MessageInput) {
    val threads = input.threads ?: return
    val isOpen = input.suggestions?.title == THREADS_TITLE
    if (!isOpen) return
    val lacksSome = remember(threads) { threads.lacksSome() }
    DisposableEffect(threads, lacksSome) {
        val close = if (lacksSome) threads.read() else null
        onDispose { close?.invoke() }
    }
    LaunchedEffect(threads) { threads.changes().collect { input.threadsChanged() } }
}

/** Gives the names of threads in the box the accent [color], and leaves every place as it is. */
@Suppress("DEPRECATION") // A field with a TextFieldValue takes no OutputTransformation.
private class NamedWords(private val names: Set<String>, private val color: Color) :
    VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val places = text.text.findNames(names)
        if (places.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        val shown = buildAnnotatedString {
            append(text)
            for (place in places) addStyle(SpanStyle(color), place.start, place.end)
        }
        return TransformedText(shown, OffsetMapping.Identity)
    }

    override fun equals(other: Any?) =
        other is NamedWords && other.names == names && other.color == color

    override fun hashCode() = 31 * names.hashCode() + color.hashCode()
}

/** How the box shows its text, with the threads that the app knows of now. */
@Composable
@Suppress("DEPRECATION") // A field with a TextFieldValue takes no OutputTransformation.
internal fun rememberNamedWords(input: MessageInput, color: Color): VisualTransformation {
    val threads = input.threads ?: return VisualTransformation.None
    var names by remember(threads) { mutableStateOf(threads.all().names()) }
    LaunchedEffect(threads) { threads.changes().collect { names = threads.all().names() } }
    return remember(names, color) {
        if (names.isEmpty()) VisualTransformation.None else NamedWords(names, color)
    }
}

private fun List<NamedByTitle>.names(): Set<String> =
    flatMapTo(HashSet()) { (thread) -> listOf(thread.title, thread.nameWithId) }

/**
 * The words of a sent message with the [names] in it marked as links to their threads. One that the
 * project has, by the ids in [linked], stands there without its "@".
 */
internal fun String.withNames(names: List<NamedThread>, linked: Set<String>): AnnotatedString {
    val ids = names.filter { it.id in linked }.associate { it.name to it.id }
    val places = if (ids.isEmpty()) emptyList() else findNames(names.map { it.name })
    return buildAnnotatedString {
        var at = 0
        for (place in places) {
            val id = ids[place.name] ?: continue
            append(this@withNames, at, place.start)
            val start = length
            append(place.name)
            addStringAnnotation(THREAD, id, start, length)
            at = place.end
        }
        append(this@withNames, at, this@withNames.length)
    }
}

/** Words that the person sent, in which the [names] of threads lead to these. */
@Composable
internal fun SentWords(
    text: String,
    names: List<NamedThread>,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
    onTextLayout: (TextLayoutResult) -> Unit = {},
) {
    val threads = LocalChatThreads.current
    val named = remember(text, names) { text.withNames(names, names.mapTo(HashSet()) { it.id }) }
    val linked = rememberLinkedThreads(named, threads)
    val accent = MaterialTheme.colorScheme.primary
    val shown =
        remember(text, names, linked, threads, accent) {
            val words = text.withNames(names, linked.keys).withSigns(linked.keys)
            val links =
                words.getStringAnnotations(THREAD, 0, words.length).mapNotNull { link ->
                    val session = linked[link.item]?.session ?: return@mapNotNull null
                    link to { _: String -> threads?.open(session) ?: Unit }
                }
            words.withLinks(links, accent)
        }
    Text(
        shown,
        modifier,
        color = color,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        style = conversationText,
        inlineContent = rememberSigns(linked.keys, threads),
        onTextLayout = onTextLayout,
    )
}
