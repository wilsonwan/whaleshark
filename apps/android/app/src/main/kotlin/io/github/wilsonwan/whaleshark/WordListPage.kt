package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.MAX_HEARD_AS
import io.github.wilsonwan.whaleshark.protocol.SpellingProblem
import io.github.wilsonwan.whaleshark.protocol.WORD_LIST_LIMIT
import io.github.wilsonwan.whaleshark.protocol.WordListTerm
import io.github.wilsonwan.whaleshark.protocol.readWordListChanged
import io.github.wilsonwan.whaleshark.protocol.spelling
import io.github.wilsonwan.whaleshark.protocol.spellingProblem
import io.github.wilsonwan.whaleshark.sessions.DictationCalls
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch

private const val FULL_LIST = "This list is full. It holds $WORD_LIST_LIMIT words."
private const val SAME_WORD = "Use something other than the word itself."
private const val UNDO_MS = 8_000L

/** The [ErrorCodes] of a word list, and what the person reads. */
private val refusals =
    mapOf(
        "word_list_full" to FULL_LIST,
        "term_exists" to "This word is already in this list",
        "heard_as_taken" to "Another word is heard as this",
        ErrorCodes.UNKNOWN_METHOD to "The server is too old for word lists.",
    )

private fun SessionResult.Failure.words() = refusals[code] ?: message.dictationMessage()

private val SpellingProblem.words
    get() =
        when (this) {
            SpellingProblem.LENGTH -> "Use 1 to 64 characters."
            SpellingProblem.HIDDEN -> "Remove line breaks and hidden characters."
            SpellingProblem.NO_LETTER -> "Include a letter or digit."
            SpellingProblem.WORDS -> "Use at most 4 words."
        }

/** The word list of one project, or the person's own without one, on one connection. */
@Stable
private class Words(
    private val sessions: MachineSessions,
    private val connection: Connected,
    private val project: String?,
) {
    var terms by mutableStateOf<List<WordListTerm>?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var saving by mutableStateOf(false)
        private set

    /** The word that was deleted last, while it can be put back. */
    var deleted by mutableStateOf<WordListTerm?>(null)
        private set

    private val calls
        get() = sessions.actions.dictation

    suspend fun read() {
        when (val reply = calls.wordList(connection, project)) {
            is SessionResult.Success -> {
                terms = reply.value.terms
                failure = null
            }
            is SessionResult.Failure -> failure = reply.words()
        }
    }

    suspend fun listen() =
        sessions.link.events
            .mapNotNull(::readWordListChanged)
            .filter { it.project == project }
            .collectLatest { read() }

    fun edit(entry: WordListTerm?): Editing {
        failure = null
        return Editing(sessions.machineId, project, entry)
    }

    fun forgetDeleted() {
        deleted = null
    }

    private fun change(
        then: () -> Unit,
        draft: Editing? = null,
        call: suspend DictationCalls.() -> SessionResult<*>,
    ) {
        if (saving) return
        saving = true
        fun report(message: String?) {
            if (draft == null) failure = message else draft.failure = message
        }
        report(null)
        sessions.scope.launch {
            val reply = calls.call()
            saving = false
            if (reply is SessionResult.Failure) report(reply.words()) else then()
        }
    }

    fun save(draft: Editing, term: String, heardAs: List<String>, then: () -> Unit) =
        change(then, draft) {
            val entry = draft.entry
            if (entry == null) addTerm(connection, project, term, heardAs)
            else updateTerm(connection, entry, term, heardAs)
        }

    fun delete(draft: Editing, then: () -> Unit) {
        val entry = draft.entry ?: return
        change(
            {
                deleted = entry
                then()
            },
            draft,
        ) {
            removeTerm(connection, entry)
        }
    }

    fun undo() {
        val entry = deleted ?: return
        change(::forgetDeleted) { addTerm(connection, project, entry.term, entry.heardAs) }
    }
}

@Composable
private fun rememberWords(machine: Machine?, project: String?): Words? {
    val sessions = machine?.sessions ?: return null
    val connection = machine.state() as? Connected ?: return null
    if ("dictation" !in connection.features) return null
    val words =
        retain(sessions, connection, project) {
            Words(sessions, connection, project)
        }
    LaunchedEffect(words) { words.listen() }
    LaunchedEffect(words) { words.read() }
    return words
}

/** What the sheet of a word is open for. A new word has no [entry]. */
private class Editing(val computer: String, val project: String?, val entry: WordListTerm?) {
    var term by mutableStateOf(entry?.term.orEmpty())
    val heardAs = entry?.heardAs.orEmpty().toMutableStateList()
    var checked by mutableStateOf(false)
    var failure by mutableStateOf<String?>(null)
}

@Composable
internal fun WordListPage(machine: Machine?, machines: List<Machine>, back: (() -> Unit)?) {
    val states = machines.map { it.state() }
    val able = machines.thatDictate(states)
    var computer by rememberSaveable { mutableStateOf(machine?.entry?.id) }
    var project by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf<String?>(null) }
    var editing by retain { mutableStateOf<Editing?>(null) }
    val draft = editing
    val shown =
        if (draft != null) able.find { it.entry.id == draft.computer }
        else able.find { it.entry.id == computer } ?: able.firstOrNull()
    val projects =
        shown
            ?.let {
                key(it.entry.id) { it.directory().orderedFolders(it.state() as? Connected) }
            }
            .orEmpty()
    val selected = if (draft != null) draft.project else project
    val chosen = projects.find { it.id == selected }
    val words =
        if (draft != null && draft.project != chosen?.id) null
        else key(shown?.entry?.id) { rememberWords(shown, chosen?.id) }
    val terms = words?.terms
    val conflicts =
        remember(terms) {
            terms.orEmpty().groupingBy { it.id }.eachCount().filterValues { it > 1 }.keys
        }
    LaunchedEffect(conflicts) {
        if (editing?.entry?.id in conflicts) editing = null
    }
    val full = (terms?.size ?: 0) >= WORD_LIST_LIMIT
    Page(
        "Word list",
        back,
        Modifier.testTag("word-list-settings"),
        actions =
            if (terms == null) emptyList()
            else
                listOfNotNull(
                    HeaderAction(LineIcons.search, "Search words", "words-search-open") {
                            query = ""
                        }
                        .takeIf { terms.isNotEmpty() },
                    HeaderAction(LineIcons.plus, "Add a word", "add-word", enabled = !full) {
                        editing = words.edit(null)
                    },
                ),
        search =
            query?.let {
                HeaderSearch(it, "Search words", "words-search", { text -> query = text }) {
                    query = null
                }
            },
    ) {
        if (shown == null || words == null) {
            Quiet(
                LineIcons.bookA,
                if (states.any(::loads)) CONNECTING
                else "Connect to a server that dictates to see its words.",
            )
            return@Page
        }
        val filter = query.orEmpty().trim()
        val matches =
            remember(terms, filter) {
                terms.orEmpty().filter { entry ->
                    entry.id !in conflicts &&
                        (entry.heardAs + entry.term).any { it.contains(filter, ignoreCase = true) }
                }
            }
        words.deleted?.let { DeletedLine(it, words) }
        LazyColumn(
            Modifier.weight(1f).testTag("words"),
            contentPadding = PaddingValues(top = 8.dp, bottom = 16.dp),
        ) {
            if (query == null) {
                if (able.size > 1)
                    item(key = "computer") {
                        PickRow(
                            "Computer",
                            "words-computer",
                            able.map { PickEntry(it.entry.id, it.name) },
                            shown.entry.id,
                        ) {
                            computer = it
                            project = null
                        }
                    }
                item(key = "list") {
                    PickRow(
                        "List",
                        "words-list",
                        listOf(PickEntry("", "Yours")) +
                            projects.map { PickEntry(it.id, it.data.name.oneLine()) },
                        chosen?.id.orEmpty(),
                        if (chosen == null) "Words that dictation should spell right"
                        else "Used first when you dictate in this folder",
                    ) {
                        project = it.ifEmpty { null }
                    }
                }
            }
            val note =
                when {
                    editing != null -> null
                    words.failure != null -> null
                    terms == null -> "Checking…"
                    terms.isEmpty() -> "No words yet."
                    conflicts.isNotEmpty() -> "Update the server to edit these words."
                    matches.isEmpty() -> "No word matches."
                    full -> FULL_LIST
                    else -> null
                }
            if (editing == null)
                words.failure?.let {
                    item(key = "failure") {
                        Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                            MessageLine(it)
                        }
                    }
                }
            if (note != null)
                item(key = "note") {
                    Caption(note, Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
                }
            items(matches, key = { "term-${it.id}" }, contentType = { "term" }) { entry ->
                NavRow(
                    entry.term.oneLine(),
                    "word-${entry.id}",
                    entry.heardAs
                        .takeIf { it.isNotEmpty() }
                        ?.joinToString(prefix = "Heard as ") { "“${it.oneLine()}”" },
                ) {
                    editing = words.edit(entry)
                }
            }
        }
    }
    if (draft != null && draft.entry?.id !in conflicts)
        draft.WordSheet(words?.takeIf { terms != null }) { if (editing === draft) editing = null }
}

@Composable
private fun DeletedLine(entry: WordListTerm, words: Words) {
    val shown =
        LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
            UNDO_MS,
            containsText = true,
            containsControls = true,
        ) ?: UNDO_MS
    LaunchedEffect(entry, shown) {
        delay(shown)
        words.forgetDeleted()
    }
    SlimLine(
        "${entry.term.oneLine()} deleted",
        "Undo",
        "undo-word",
        announced = true,
        enabled = !words.saving,
        onClick = words::undo,
    )
}

@Composable
private fun Editing.WordSheet(words: Words?, close: () -> Unit) {
    fun problem(heard: String) =
        spellingProblem(heard)?.words
            ?: SAME_WORD.takeIf { spelling(heard).equals(spelling(term), ignoreCase = true) }
    fun save() {
        checked = true
        if (spellingProblem(term) != null || heardAs.any { problem(it) != null }) return
        words?.save(this, spelling(term), heardAs.map(::spelling), close)
    }
    Sheet(if (entry == null) "Add a word" else "Edit word", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(top = 8.dp, bottom = 16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            SpellingField(
                "Word",
                "word",
                term,
                spellingProblem(term)?.words.takeIf { checked },
            ) {
                term = it
            }
            Caption(
                "If dictation often hears it wrong, add what it writes instead, up to $MAX_HEARD_AS times."
            )
            for ((index, heard) in heardAs.withIndex()) Row(
                Modifier.fillMaxWidth(),
                Arrangement.spacedBy(4.dp),
                Alignment.CenterVertically,
            ) {
                SpellingField(
                    "Heard as",
                    "heard-as-$index",
                    heard,
                    problem(heard).takeIf { checked },
                    Modifier.weight(1f),
                ) {
                    heardAs[index] = it
                }
                IconAction(LineIcons.x, "Remove heard as ${index + 1}", "remove-heard-$index") {
                    heardAs.removeAt(index)
                }
            }
            if (heardAs.size < MAX_HEARD_AS)
                Chip("Add “heard as”", "add-heard-as") { heardAs.add("") }
            failure?.let { MessageLine(it) }
            Action(
                "Save",
                "save-word",
                Modifier.fillMaxWidth(),
                enabled = words != null && !words.saving,
                look = Look.FILLED,
                onClick = ::save,
            )
            if (entry != null)
                Action(
                    "Delete",
                    "delete-word",
                    Modifier.fillMaxWidth(),
                    enabled = words != null && !words.saving,
                    look = Look.DANGER,
                ) {
                    words?.delete(this@WordSheet, close)
                }
        }
    }
}

@Composable
private fun SpellingField(
    label: String,
    tag: String,
    value: String,
    problem: String?,
    modifier: Modifier = Modifier,
    change: (String) -> Unit,
) =
    OutlinedTextField(
        value,
        change,
        modifier.fillMaxWidth().testTag(tag),
        label = { Text(label) },
        isError = problem != null,
        supportingText = problem?.let { { Text(it) } },
        singleLine = true,
    )
