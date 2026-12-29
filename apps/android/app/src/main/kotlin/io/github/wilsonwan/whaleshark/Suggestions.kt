package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.protocol.AgentCommand
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.FoundFiles
import io.github.wilsonwan.whaleshark.saved.SavedPrompt

internal data class SuggestionTarget(val files: FileTarget, val agent: String?, val epoch: String)

internal enum class SuggestionKind {
    SKILL,
    PROMPT,
    COMMAND,
    THREAD,
    FILE,
}

internal data class Suggestion(
    val kind: SuggestionKind,
    val label: String,
    val insertion: String,
    val about: String? = null,
)

internal class Suggestions(
    val title: String,
    val rows: List<Suggestion> = emptyList(),
    val message: String? = null,
    val incomplete: Boolean = false,
    /** Whether an answer is still awaited. The rows are then what is left of the one before. */
    val loading: Boolean = false,
    /** Why there are no files. */
    val failure: String? = null,
) {
    var active by mutableIntStateOf(0)
        private set

    /** Nothing is there to show, and nothing has to be told. */
    val isEmpty
        get() = rows.isEmpty() && message == null && title == THREADS_TITLE

    /** Keeps the row that was chosen in the list [before] this one. */
    fun after(before: Suggestions?) = apply {
        val chosen = before?.rows?.getOrNull(before.active)
        active = rows.indexOfFirst { it.insertion == chosen?.insertion }.coerceAtLeast(0)
    }

    fun move(step: Int): Boolean {
        if (rows.isEmpty()) return false
        active = (active + step).coerceIn(rows.indices)
        return true
    }
}

internal const val SKILLS_TITLE = "Skills"
internal const val FILES_TITLE = "Files"
private const val MOST_OF_A_KIND = 50
private const val ABOUT_LENGTH = 300

internal fun Char.space() = this in '\t'..'\r' || Character.isSpaceChar(this) || this == '\uFEFF'

/** The word at the caret that opens a list. */
internal data class Word(val start: Int, val end: Int, val query: String, val slash: Boolean)

internal fun TextFieldValue.word(): Word? {
    if (!selection.collapsed) return null
    val caret = selection.start
    if (caret > 0 && caret < text.length && Character.isSurrogatePair(text[caret - 1], text[caret]))
        return null
    var start = caret
    while (start > 0 && !text[start - 1].space()) start--
    if (start == caret) return null
    if (text[start] == '@') return Word(start, caret, text.substring(start + 1, caret), false)
    if (text[start] != '/') return null
    var end = caret
    while (end < text.length && !text[end].space()) end++
    return Word(start, end, text.substring(start + 1, end), true)
}

internal fun String.foldCase() = buildString {
    var index = 0
    while (index < this@foldCase.length) {
        val point = this@foldCase.codePointAt(index)
        appendCodePoint(Character.toLowerCase(Character.toUpperCase(point)))
        index += Character.charCount(point)
    }
}

private fun <T> List<T>.matching(needle: String, name: (T) -> String): List<T> {
    val named = map { it to name(it).foldCase() }.filter { needle in it.second }
    val (first, other) = named.partition { it.second.startsWith(needle) }
    return (first + other).take(MOST_OF_A_KIND).map { it.first }
}

private val spaces = Regex("\\s+")

private fun String.about() = take(ABOUT_LENGTH).trim().replace(spaces, " ").ifEmpty { null }

/** What the server knows for a word with a slash. */
internal data class KnownNames(
    val skills: List<AgentCommand>,
    val commands: List<AgentCommand>,
    val failure: String?,
) {
    /**
     * Skills first, then the saved [prompts], then the agent's own commands. Null when nothing
     * matches a [query], as most words with a slash are paths.
     */
    fun matches(prompts: List<SavedPrompt>, query: String): Suggestions? {
        val needle = query.foldCase()
        val listed = skills.mapTo(HashSet()) { it.name }
        val (reported, own) = commands.filter { it.name !in listed }.partition { it.skill }
        fun row(kind: SuggestionKind) = { it: AgentCommand ->
            Suggestion(kind, "/${it.name}", "/${it.name} ", (it.description ?: it.hint)?.about())
        }
        val rows =
            (skills + reported).matching(needle) { it.name }.map(row(SuggestionKind.SKILL)) +
                prompts
                    .matching(needle) { it.name }
                    .map {
                        Suggestion(SuggestionKind.PROMPT, it.name, it.text, it.text.about())
                    } +
                own.matching(needle) { it.name }.map(row(SuggestionKind.COMMAND))
        return when {
            rows.isNotEmpty() -> Suggestions(SKILLS_TITLE, rows)
            query.isEmpty() -> Suggestions(SKILLS_TITLE, message = failure ?: "No skills found.")
            else -> null
        }
    }
}

internal fun FoundFiles.matches(): Suggestions {
    val rows = paths.map { path ->
        val mention = if (path.any { it.space() }) "@\"$path\" " else "@$path "
        Suggestion(
            SuggestionKind.FILE,
            path.substringAfterLast('/'),
            mention,
            path.substringBeforeLast('/', "").ifEmpty { null },
        )
    }
    return Suggestions(
        FILES_TITLE,
        rows,
        if (rows.isEmpty()) "No file matches." else null,
        !complete,
    )
}

/** What is left of these files for a longer [query], until its own answer is here. */
internal fun Suggestions?.narrowed(query: String): Suggestions {
    val needle = query.foldCase()
    val left =
        this?.rows
            ?.filter { it.kind == SuggestionKind.FILE && needle in it.insertion.foldCase() }
            .orEmpty()
    return Suggestions(FILES_TITLE, left, incomplete = this?.incomplete == true, loading = true)
}

/** The message with [row] in place of [word], and the caret behind it. */
internal fun String.with(word: Word, row: Suggestion): TextFieldValue {
    val before = take(word.start)
    val after = drop(word.end)
    // Agents run a command of their own only at the start of a message.
    if (row.kind == SuggestionKind.COMMAND && before.isNotEmpty()) {
        val rest =
            before + if (after.startsWith(' ') || after.startsWith('\t')) after.drop(1) else after
        return TextFieldValue(row.insertion + rest, TextRange(row.insertion.length + rest.length))
    }
    return TextFieldValue(
        before + row.insertion + after,
        TextRange(word.start + row.insertion.length),
    )
}
