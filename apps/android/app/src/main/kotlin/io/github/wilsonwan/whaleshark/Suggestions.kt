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

internal data class SuggestionTarget(
    val files: FileTarget?,
    val agent: String?,
    val epoch: String,
    val model: String? = null,
)

internal enum class SuggestionKind {
    ACTION,
    SESSION,
    SIDE,
    PROJECT,
    MODEL,
    PULL,
    FOLDER,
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
    val textSkill: String? = null,
    val conversation: ConversationSource? = null,
)

internal class Suggestions(
    val title: String,
    val rows: List<Suggestion> = emptyList(),
    val message: String? = null,
    val incomplete: Boolean = false,
    /** Whether any source is still answering. Visible rows can already be picked. */
    val loading: Boolean = false,
    val failure: String? = null,
    val insertOnly: Boolean = false,
    val warning: String? = null,
) {
    private var movedTo by mutableIntStateOf(-1)
    val active
        get() = movedTo.coerceAtLeast(0)

    /** Nothing is there to show, and nothing has to be told. */
    val isEmpty
        get() = rows.isEmpty() && message == null && title == THREADS_TITLE

    /** Keeps the row that was chosen in the list [before] this one. */
    fun after(before: Suggestions?) = apply {
        val chosen = before?.rows?.getOrNull(before.movedTo) ?: return@apply
        movedTo = rows.indexOfFirst {
            it.kind == chosen.kind &&
                it.insertion == chosen.insertion &&
                it.conversation == chosen.conversation
        }
    }

    fun move(step: Int): Boolean {
        if (rows.isEmpty()) return false
        val next = (active + step).coerceIn(rows.indices)
        if (next != active) movedTo = next
        return true
    }
}

internal const val SKILLS_TITLE = "Skills"
internal const val FILES_TITLE = "Files"
private const val MOST_OF_A_KIND = 50
private const val ABOUT_LENGTH = 300

internal fun Char.space() = this in '\t'..'\r' || Character.isSpaceChar(this) || this == '\uFEFF'

/** The word at the caret that opens a list. */
internal data class Word(val start: Int, val end: Int, val query: String, val sign: Char) {
    val listsNames
        get() = sign == '/' || sign == ':'
}

internal fun TextFieldValue.word(): Word? {
    if (!selection.collapsed) return null
    val caret = selection.start
    if (caret > 0 && caret < text.length && Character.isSurrogatePair(text[caret - 1], text[caret]))
        return null
    var start = caret
    while (start > 0 && !text[start - 1].space()) start--
    if (start == caret) return null
    val sign = text[start]
    if (sign == '@' || sign == '#')
        return Word(start, caret, text.substring(start + 1, caret), sign)
    if (sign != '/' && sign != ':') return null
    var end = caret
    while (end < text.length && !text[end].space()) end++
    return Word(start, end, text.substring(start + 1, end), sign)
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

/** What the server knows for a word starting with a slash or a colon. */
internal data class KnownNames(
    val skills: List<AgentCommand>,
    val commands: List<AgentCommand>,
    val failure: String?,
    val localFailure: String?,
) {
    /**
     * Skills first, then the saved [prompts], then the agent's own commands. A slash with no
     * matches closes the list, as most words with a slash are paths.
     */
    fun matches(prompts: List<SavedPrompt>, word: Word, showSkills: Boolean): Suggestions? {
        val needle = word.query.foldCase()
        val insertOnly = word.sign == ':'
        val listed = if (showSkills) skills.mapTo(HashSet()) { it.name } else emptySet()
        val (reported, own) = commands.filter { it.name !in listed }.partition { it.skill }
        val available =
            when {
                insertOnly -> skills.filter { it.canInsertText }
                showSkills -> skills + reported
                else -> emptyList()
            }
        fun row(kind: SuggestionKind) = { entry: AgentCommand ->
            Suggestion(
                kind,
                if (insertOnly) entry.name else "/${entry.name}",
                "/${entry.name} ",
                (entry.description ?: entry.hint)?.about(),
                entry.name.takeIf { kind == SuggestionKind.SKILL && entry.canInsertText },
            )
        }
        val rows =
            buildList<Suggestion> {
                available.matching(needle) { it.name }.mapTo(this, row(SuggestionKind.SKILL))
                if (!insertOnly) {
                    prompts
                        .matching(needle) { it.name }
                        .mapTo(this) {
                            Suggestion(SuggestionKind.PROMPT, it.name, it.text, it.text.about())
                        }
                    own.matching(needle) { it.name }.mapTo(this, row(SuggestionKind.COMMAND))
                }
            }
        val problem = failure ?: localFailure.takeIf { insertOnly }
        return when {
            rows.isNotEmpty() -> Suggestions(SKILLS_TITLE, rows, insertOnly = insertOnly)
            problem != null -> Suggestions(SKILLS_TITLE, message = problem, failure = problem)
            insertOnly -> Suggestions(SKILLS_TITLE, message = "No skills to insert.")
            word.query.isEmpty() && !showSkills ->
                Suggestions(SKILLS_TITLE, message = "No prompts or commands found.")
            word.query.isEmpty() -> Suggestions(SKILLS_TITLE, message = "No skills found.")
            else -> null
        }
    }
}

internal fun FoundFiles.matches(): Suggestions {
    fun row(path: String, kind: SuggestionKind) =
        Suggestion(
            kind,
            path.substringAfterLast('/'),
            mention(path),
            path.substringBeforeLast('/', "").ifEmpty { null },
        )
    val rows =
        folders.map { row(it, SuggestionKind.FOLDER) } + paths.map { row(it, SuggestionKind.FILE) }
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
            ?.filter {
                (it.kind == SuggestionKind.FILE || it.kind == SuggestionKind.FOLDER) &&
                    needle in it.insertion.foldCase()
            }
            .orEmpty()
    return Suggestions(FILES_TITLE, left, incomplete = this?.incomplete == true, loading = true)
}

/** The message with [row] in place of [word], and the caret behind it. */
internal fun String.with(word: Word, row: Suggestion): TextFieldValue {
    // Agents run a command of their own only at the start of a message.
    if (row.kind == SuggestionKind.COMMAND && word.start > 0) {
        val before = take(word.start)
        val after = drop(word.end)
        val rest =
            before + if (after.startsWith(' ') || after.startsWith('\t')) after.drop(1) else after
        return TextFieldValue(row.insertion + rest, TextRange(row.insertion.length + rest.length))
    }
    return replacing(word, row.insertion)
}

internal fun String.replacing(word: Word, text: String) =
    TextFieldValue(replaceRange(word.start, word.end, text), TextRange(word.start + text.length))
