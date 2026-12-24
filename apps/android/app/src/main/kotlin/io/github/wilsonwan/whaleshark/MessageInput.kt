package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal data class SuggestionTarget(val files: FileTarget, val agent: String?, val epoch: String)

internal data class Suggestion(
    val label: String,
    val insertion: String,
    val hint: String? = null,
    val description: String? = null,
)

internal class Suggestions(
    val title: String,
    val rows: List<Suggestion> = emptyList(),
    val message: String? = null,
    val incomplete: Boolean = false,
) {
    var active by mutableIntStateOf(0)
        private set

    fun move(step: Int): Boolean {
        if (rows.isEmpty()) return false
        active = (active + step).coerceIn(rows.indices)
        return true
    }

    val loading
        get() = rows.isEmpty() && message == null
}

private fun Char.space() = this in '\t'..'\r' || Character.isSpaceChar(this) || this == '\uFEFF'

private data class Word(val start: Int, val end: Int, val query: String, val command: Boolean)

private fun TextFieldValue.word(): Word? {
    if (!selection.collapsed) return null
    val caret = selection.start
    if (caret > 0 && caret < text.length && Character.isSurrogatePair(text[caret - 1], text[caret]))
        return null
    var start = caret
    while (start > 0 && !text[start - 1].space()) start--
    if (start == caret) return null
    if (text[start] == '@') return Word(start, caret, text.substring(start + 1, caret), false)
    if (start != 0 || text[0] != '/') return null
    var end = caret
    while (end < text.length && !text[end].space()) end++
    return Word(0, end, text.substring(1, end), true)
}

private fun String.foldCase() = buildString {
    var index = 0
    while (index < this@foldCase.length) {
        val point = this@foldCase.codePointAt(index)
        appendCodePoint(Character.toLowerCase(Character.toUpperCase(point)))
        index += Character.charCount(point)
    }
}

private fun SessionCommands.matches(query: String): Suggestions {
    if (!known)
        return Suggestions("Commands", message = "Commands are listed once the agent has started.")
    val needle = query.foldCase()
    val prefix = mutableListOf<AgentCommand>()
    val other = mutableListOf<AgentCommand>()
    for (command in commands) {
        val name = command.name.foldCase()
        when {
            name.startsWith(needle) -> prefix.add(command)
            needle in name -> other.add(command)
        }
    }
    val rows =
        (prefix + other).take(50).map {
            Suggestion("/${it.name}", "/${it.name} ", it.hint, it.description)
        }
    return Suggestions("Commands", rows, if (rows.isEmpty()) "No command matches." else null)
}

private fun FoundFiles.matches(): Suggestions {
    val rows = paths.map { path ->
        val folder = path.substringBeforeLast('/', "")
        val mention = if (path.any { it.space() }) "@\"$path\" " else "@$path "
        Suggestion(
            path.substringAfterLast('/'),
            mention,
            if (folder.isEmpty()) null else "$folder/",
        )
    }
    return Suggestions("Files", rows, if (rows.isEmpty()) "No file matches." else null, !complete)
}

internal class MessageInput(
    private val machine: MachineSessions,
    private val key: DraftKey,
    private val editable: () -> Boolean,
    private val uploadAgent: () -> String?,
    private val project: () -> String?,
    private val target: (Connected) -> SuggestionTarget?,
) {
    val draft
        get() = machine.drafts[key]

    private var revision by mutableIntStateOf(0)
    var attachmentErrors by mutableStateOf(emptyList<String>())
        private set

    fun invalidatePicker() {
        revision++
        attachmentErrors = emptyList()
    }

    fun report(error: String) {
        attachmentErrors = listOf(error)
    }

    fun attachmentTarget(): AttachmentTarget? {
        if (!machine.scope.isActive || !editable() || machine.drafts.sending(key)) return null
        val connection = machine.connection ?: return null
        val location = target(connection) ?: return null
        val agent = machine.agents.agent(connection, location.agent ?: return null) ?: return null
        if (!agent.files && !agent.images) return null
        return AttachmentTarget(this, connection, location, agent, draft, revision)
    }

    fun current(shown: AttachmentTarget) =
        machine.connection === shown.connection && shown == attachmentTarget()

    fun attach(shown: AttachmentTarget, files: List<PickedFile>, errors: List<String>) {
        if (!current(shown)) {
            files.forEach { it.release() }
            return
        }
        invalidatePicker()
        if (machine.closing()) {
            files.forEach { it.release() }
            attachmentErrors = listOf(CLOSING)
            return
        }
        val accepted = draft.chips.toMutableList()
        val messages = errors.toMutableList()
        for (file in files) {
            val chip = UploadChip(file)
            val reason = chip.rejection(accepted, shown.agent)
            if (reason == null) accepted.add(chip)
            else {
                messages.add(cutMessage("$reason ${chip.name}"))
                chip.discard()
            }
        }
        val added = accepted.drop(draft.chips.size)
        if (added.isNotEmpty()) {
            dismiss()
            val updated = draft.withChips(accepted)
            machine.drafts[key] = updated
            if (draft === updated)
                added.forEach { it.upload(machine, shown.connection, uploadAgent) }
            else {
                added.forEach(UploadChip::discard)
                messages.add("All draft slots are busy. Try again.")
            }
        }
        attachmentErrors = messages
    }

    fun retry(shown: AttachmentTarget, chip: UploadChip) {
        if (!current(shown) || chip !in draft.chips || chip.state !is ChipState.Failed) return
        if (machine.closing()) {
            attachmentErrors = listOf(CLOSING)
            return
        }
        val problem = chip.rejection(draft.chips - chip, shown.agent)
        attachmentErrors =
            if (problem == null) emptyList() else listOf(cutMessage("$problem ${chip.name}"))
        if (problem == null) chip.upload(machine, shown.connection, uploadAgent)
    }

    fun remove(shown: Draft, chip: UploadChip) {
        if (!editable() || machine.drafts.sending(key) || draft !== shown || chip !in shown.chips)
            return
        dismiss()
        attachmentErrors = emptyList()
        machine.drafts[key] = shown.withChips(shown.chips - chip)
    }

    fun remove(shown: Draft, excerpt: Excerpt) {
        if (!editable() || machine.drafts.sending(key) || draft !== shown) return
        machine.drafts[key] = shown.withExcerpts(shown.excerpts - excerpt)
    }

    fun moveCaret(index: Int) {
        selection = TextRange(index)
        composition = null
    }

    private var selection by mutableStateOf<TextRange?>(null)
    private var composition by mutableStateOf<TextRange?>(null)
    val value
        get() = TextFieldValue(draft.text, selection ?: TextRange(draft.text.length), composition)

    var focused by mutableStateOf(false)
        private set

    private class Opening(
        val connection: Connected,
        val target: SuggestionTarget,
        var word: Word,
        var draft: Draft,
    ) {
        var commands: SessionResult<SessionCommands>? = null
    }

    @Volatile private var open: Opening? = null
    var suggestions by mutableStateOf<Suggestions?>(null)
        private set

    private var commandJob: Job? = null
    private var fileJob: Job? = null
    @Volatile private var nextStart = machine.clock.markNow()

    /** A sign that waits for the focus, without which nothing is listed. */
    private var begun: Char? = null

    /** Writes the sign that lists the files of the project, or the skills, once in the box. */
    fun begin(sign: Char) {
        begun = sign
        if (focused) writeBegun()
    }

    private fun writeBegun() {
        val sign = begun ?: return
        begun = null
        if (sign == '/') replace(0, 0, "$sign", " ")
        else replace(value.selection.min, value.selection.max, "$sign", " ")
    }

    /** Puts [text] where the caret is, on lines of its own. */
    fun putIn(text: String) = replace(value.selection.min, value.selection.max, text, "\n")

    private fun replace(start: Int, end: Int, text: String, gap: String) {
        val before = draft.text.take(start)
        val after = draft.text.drop(end)
        val head = before + (if (before.lastOrNull()?.space() == false) gap else "") + text
        val tail = (if (after.firstOrNull()?.space() == false) gap else "") + after
        change(TextFieldValue(head + tail, TextRange(head.length)))
    }

    private val listed
        get() =
            machine.connection?.let { connection -> target(connection)?.let { connection to it } }

    val listsFiles
        get() = listed != null

    val listsSkills
        get() = listed?.let { (connection, target) -> hasSkills(connection, target) } == true

    private fun hasSkills(connection: Connected, target: SuggestionTarget) =
        target.files is FileTarget.Session &&
            target.agent != null &&
            machine.agents.agent(connection, target.agent)?.commands == true

    fun focus(active: Boolean) {
        focused = active
        if (active) writeBegun()
        if (!active) {
            composition = null
            fileJob?.cancel()
            dismiss()
        }
    }

    fun dismiss() {
        open = null
        suggestions = null
        commandJob?.cancel()
    }

    private fun live(connection: Connected, word: Word): SuggestionTarget? {
        if (!focused || !editable() || !machine.scope.isActive || machine.connection !== connection)
            return null
        val current = target(connection) ?: return null
        return current.takeIf { !word.command || hasSkills(connection, it) }
    }

    private fun current(read: Opening) =
        open === read &&
            draft === read.draft &&
            live(read.connection, read.word) == read.target &&
            value.word() == read.word

    fun validate() {
        val read = open ?: return
        if (!current(read)) {
            fileJob?.cancel()
            dismiss()
        }
    }

    fun edit(text: String) {
        if (editable()) {
            invalidatePicker()
            machine.drafts[key] = draft.edit(text, ProtocolLimits.MAX_MESSAGE_LENGTH)
        }
    }

    var pastedKey by mutableStateOf<PastedKey?>(null)
        private set

    /** Takes an edit from the text field, where a pasted key opens [pastedKey] instead. */
    fun type(next: TextFieldValue) {
        val paste = pasteBetween(value, next)
        val match = paste?.let { matchKey(it.text) }
        val project = project()
        if (paste == null || match == null || project == null || !editable() || pastedKey != null)
            return change(next)
        dismiss()
        pastedKey = PastedKey(match, project, paste)
    }

    fun projectVariables(id: String) =
        machine.link.directory.snapshot.value.project(id)?.variables.orEmpty()

    fun dismissKey(shown: PastedKey) {
        if (pastedKey === shown && !shown.saving) pastedKey = null
    }

    fun pasteAsIs(shown: PastedKey) {
        if (pastedKey !== shown || shown.saving) return
        pastedKey = null
        insert(shown.paste, shown.paste.text)
    }

    fun storeKey(shown: PastedKey) {
        if (pastedKey !== shown || shown.saving || !shown.validName) return
        val connection = machine.connection
        if (connection == null) {
            shown.error = "Connect to the machine to store the key."
            return
        }
        val name = shown.name
        shown.saving = true
        shown.error = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val result =
                try {
                    machine.actions.write(connection) {
                        saveSecret(shown.project, name, shown.match.key)
                    }
                } finally {
                    shown.saving = false
                }
            when (result) {
                is SessionResult.Success ->
                    if (pastedKey === shown) {
                        pastedKey = null
                        insert(shown.paste, "\$$name")
                    }
                is SessionResult.Failure -> shown.error = result.projectMessage()
                null -> shown.error = "The connection changed. Try again."
            }
        }
    }

    private fun insert(paste: Paste, text: String) {
        val current = value
        val unchanged = current.text == paste.into
        val start = if (unchanged) paste.start else current.selection.min
        val end = if (unchanged) paste.end else current.selection.max
        change(
            TextFieldValue(
                current.text.replaceRange(start, end, text),
                TextRange(start + text.length),
            )
        )
    }

    fun change(next: TextFieldValue) {
        if (!editable()) return
        val previous = value
        if (next.text != previous.text) {
            edit(next.text)
            if (draft.text != next.text) return dismiss()
        }
        selection = next.selection
        composition = next.composition
        if (previous.text == next.text && previous.selection == next.selection) return
        val word = next.word() ?: return dismiss()
        val connection = machine.connection ?: return dismiss()
        val target = live(connection, word) ?: return dismiss()
        val old = open
        if (
            old != null &&
                old.connection === connection &&
                old.target == target &&
                old.word.command == word.command
        ) {
            val sameQuery = old.word.start == word.start && old.word.query == word.query
            if (sameQuery || word.command) {
                old.word = word
                old.draft = draft
                if (!sameQuery) showCommands(old)
                return
            }
        } else dismiss()
        val read = Opening(connection, target, word, draft)
        open = read
        if (word.command) {
            val session = target.files as FileTarget.Session
            suggestions = Suggestions("Commands")
            commandJob =
                machine.scope.launch {
                    if (!current(read)) return@launch
                    val result = machine.actions.commands(connection, session.id)
                    if (current(read)) {
                        read.commands = result
                        showCommands(read)
                    }
                }
        } else if (
            word.query.codePointCount(0, word.query.length) > ProtocolLimits.MAX_FIND_QUERY_LENGTH
        ) {
            suggestions = Suggestions("Files", message = "No file matches.")
        } else {
            suggestions = Suggestions("Files")
            if (fileJob?.isActive != true) fileJob = machine.scope.launch { search() }
        }
    }

    private fun showCommands(read: Opening) {
        suggestions =
            when (val result = read.commands) {
                null -> Suggestions("Commands")
                is SessionResult.Failure -> Suggestions("Commands", message = result.message)
                is SessionResult.Success -> result.value.matches(read.word.query)
            }
    }

    private suspend fun search() {
        while (true) {
            delay(-nextStart.elapsedNow())
            val read = open ?: return
            if (!current(read) || read.word.command || suggestions?.loading != true) return
            val result =
                machine.actions.files(read.connection, read.target.files, read.word.query) {
                    if (open !== read || !nextStart.hasPassedNow()) return@files false
                    nextStart = machine.clock.markNow() + 150.milliseconds
                    true
                } ?: continue
            if (current(read)) {
                suggestions =
                    when (result) {
                        is SessionResult.Failure -> Suggestions("Files", message = result.message)
                        is SessionResult.Success -> result.value.matches()
                    }
                return
            }
            if (open === read) return
        }
    }

    fun pick(shown: Suggestions, row: Suggestion) {
        val read = open ?: return
        if (shown !== suggestions || row !in shown.rows || !current(read)) return
        val word = read.word
        val text = draft.text.replaceRange(word.start, word.end, row.insertion)
        dismiss()
        change(TextFieldValue(text, TextRange(word.start + row.insertion.length)))
    }
}
