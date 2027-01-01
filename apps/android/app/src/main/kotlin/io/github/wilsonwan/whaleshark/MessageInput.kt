package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.saved.SavedPrompt
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal class MessageInput(
    val machine: MachineSessions,
    private val key: DraftKey,
    private val editable: () -> Boolean,
    private val uploadAgent: () -> String?,
    private val project: () -> String?,
    private val onEmpty: () -> Unit = {},
    private val mission: () -> String? = { null },
    /** Shows the answer that the words of an excerpt are from. */
    val go: ((AnswerPlace) -> Unit)? = null,
    private val local: Dictated? = null,
    val limit: Int = ProtocolLimits.MAX_MESSAGE_LENGTH,
    private val offlineTarget: (() -> SuggestionTarget?)? = null,
    private val target: (Connected) -> SuggestionTarget?,
) {
    val draft
        get() = local?.draft ?: machine.drafts[key]

    var showAdd by mutableStateOf(false)
    var showKept by mutableStateOf(false)
    var showPrompts by mutableStateOf(false)
    var showFolders by mutableStateOf(false)
    var opened by mutableStateOf<OpenedExcerpt?>(null)
    var choosing by mutableStateOf<PartChoice?>(null)
    var dictationShortcut: (() -> Unit)? = null

    fun leave() {
        focus(false)
        insertion = null
        showAdd = false
        showKept = false
        showPrompts = false
        showFolders = false
        opened = null
        choosing = null
    }

    val offersLater
        get() =
            local == null &&
                temporary.isEmpty() &&
                review == null &&
                editable() &&
                !machine.dictation.owns(this) &&
                machine.drafts.offersLater(key)

    private class Removal(val name: String, val expiry: Job)

    private val removals = mutableStateMapOf<KeptMessage, Removal>()

    fun removalName(row: KeptMessage) = removals[row]?.name

    val removedKept
        get() = removals.keys

    val kept
        get() = machine.drafts.kept(key)

    fun exchange(pick: KeptMessage? = null) {
        if (!offersLater) return
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val error = machine.drafts.exchange(key, pick)
            if (error != null) return@launch report(error)
            dismiss()
            invalidatePicker()
            moveCaret(draft.text.length)
        }
    }

    fun changeRemoval(
        row: KeptMessage,
        name: String,
        undo: Boolean,
        time: Long,
        onFailure: () -> Unit,
    ) {
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val error =
                if (undo) machine.drafts.undoRemoval(key, row)
                else machine.drafts.removeKept(key, row)
            if (error != null) {
                report(error)
                onFailure()
            } else if (undo) removals.remove(row)?.expiry?.cancel()
            else {
                val expiry =
                    machine.scope.launch {
                        delay(time)
                        removals.remove(row)
                    }
                removals[row] = Removal(name, expiry)
            }
        }
    }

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
        if (
            !machine.scope.isActive ||
                !editable() ||
                machine.dictation.owns(this) ||
                machine.drafts.sending(key)
        )
            return null
        val connection = machine.connection
        val location =
            if (connection != null) target(connection) ?: return null
            else offlineTarget?.invoke() ?: return null
        if (location.files == null) return null
        val id = location.agent ?: return null
        val agent =
            if (connection != null) machine.agents.agent(connection, id) ?: return null
            else machine.agents.last(id) ?: return null
        if (!agent.files && !agent.images) return null
        return AttachmentTarget(this, connection, location, agent, draft, revision)
    }

    fun photoDestination(target: AttachmentTarget) =
        listOf(key.machine, key.session, key.request, target.location.epoch, project())

    fun current(shown: AttachmentTarget) =
        machine.connection === shown.connection && shown == attachmentTarget()

    fun attach(shown: AttachmentTarget, files: List<PickedFile>, errors: List<String>): Boolean {
        if (!current(shown)) {
            files.forEach { it.release() }
            return false
        }
        invalidatePicker()
        if (shown.connection == null && machine.drafts.copies == null) {
            files.forEach { it.release() }
            report("Could not save attachments on this phone.")
            return false
        }
        if (machine.closing()) {
            files.forEach { it.release() }
            attachmentErrors = listOf(CLOSING)
            return false
        }
        val accepted = draft.chips.toMutableList()
        val messages = errors.toMutableList()
        val limits = machine.lastAttachmentLimits
        val prepare =
            machine.drafts.copies != null && (offlineTarget != null || key.session == null)
        val pictures = mutableListOf<UploadChip>()
        var remaining = limits.total - accepted.sumOf { it.reservedBytes }
        for (file in files) {
            val chip = UploadChip(file)
            if (chip.pasted != null) chip.pasteRange = value.selection
            val resize = prepare && file.image
            val reason =
                chip.rejection(accepted, shown.agent, limits, prepare)
                    ?: if (chip.pageNote != null && draft.withChips(accepted + chip).overfull)
                        "The message with this note is too long. Shorten it and try again."
                    else if ((if (resize) 1L else file.size) + pictures.size > remaining)
                        "Attachments are limited to ${limits.total / 1048576} MiB altogether."
                    else null
            if (reason == null) {
                accepted.add(chip)
                if (resize) pictures.add(chip) else remaining -= file.size
            } else {
                messages.add(cutMessage("$reason ${chip.name}"))
                chip.discard()
            }
        }
        val budget = pictureBudget(pictures.map { it.size }, remaining, limits.image)
        for (picture in pictures) picture.budget = minOf(budget, picture.size)
        val added = accepted.drop(draft.chips.size)
        if (added.isNotEmpty()) {
            dismiss()
            val updated = draft.withChips(accepted)
            machine.drafts[key] = updated
            if (draft === updated)
                added.forEach { chip ->
                    if (prepare && chip.pasted == null) chip.prepare(machine, key, uploadAgent)
                    else
                        chip.upload(
                            machine,
                            checkNotNull(shown.connection),
                            { chip.pasteRange?.let { putIn(chip, it) } },
                            uploadAgent,
                        )
                }
            else {
                added.forEach(UploadChip::discard)
                messages.add("All draft slots are busy. Try again.")
            }
        }
        attachmentErrors = messages
        return added.any { it in draft.chips }
    }

    fun retry(shown: AttachmentTarget, chip: UploadChip) {
        if (!current(shown) || chip !in draft.chips) return
        if (chip.state !is ChipState.Failed && chip.state != ChipState.Local) return
        if (machine.closing()) {
            attachmentErrors = listOf(CLOSING)
            return
        }
        val prepare = chip.saved == null && machine.drafts.copies != null && chip.pasted == null
        val problem =
            chip.rejection(draft.chips - chip, shown.agent, machine.lastAttachmentLimits, prepare)
        attachmentErrors =
            if (problem == null) emptyList() else listOf(cutMessage("$problem ${chip.name}"))
        if (problem != null) return
        if (prepare) chip.prepare(machine, key, uploadAgent)
        else shown.connection?.let { chip.upload(machine, it, agent = uploadAgent) }
    }

    fun remove(shown: Draft, chip: UploadChip) {
        if (!editable() || machine.drafts.sending(key) || draft !== shown || chip !in shown.chips)
            return
        dismiss()
        attachmentErrors = emptyList()
        replaceDraft(shown.withChips(shown.chips - chip))
    }

    fun remove(shown: Draft, excerpt: Excerpt) {
        if (!editable() || machine.drafts.sending(key) || draft !== shown) return
        replaceDraft(shown.withExcerpts(shown.excerpts - excerpt))
    }

    /** Keeps the [comment] on opened words with the message, from its first letter. */
    fun write(comment: String, on: OpenedExcerpt) {
        if (!editable() || machine.drafts.sending(key)) return
        val excerpts = draft.excerpts.toMutableList()
        val excerpt = on.excerptIn(excerpts) ?: return
        on.comment = comment
        excerpts[on.index] = excerpt.withComment(comment)
        if (excerpts != draft.excerpts) replaceDraft(draft.withExcerpts(excerpts, joined = false))
    }

    /** Ends what [write] began, and makes one of words that now have the same comment twice. */
    fun closeExcerpt() {
        opened = null
        if (!editable() || machine.drafts.sending(key)) return
        val excerpts = draft.excerpts.distinctExcerpts()
        if (excerpts != draft.excerpts) replaceDraft(draft.withExcerpts(excerpts))
    }

    fun moveCaret(index: Int) {
        if (open?.inserting != null && value.selection != TextRange(index)) dismiss()
        selection = TextRange(index)
        composition = null
    }

    private var selection by mutableStateOf<TextRange?>(null)
    private var composition by mutableStateOf<TextRange?>(null)
    val value
        get() = TextFieldValue(draft.text, selection ?: TextRange(draft.text.length), composition)

    private var ofMission: ThreadsToName? = null

    /** The threads that the message can name, in the chat of a project. */
    val threads: ThreadsToName?
        get() {
            val id = mission() ?: return null
            return ofMission?.takeIf { it.mission == id }
                ?: ThreadsToName(machine, id).also { ofMission = it }
        }

    private fun wordOf(value: TextFieldValue) = value.word() ?: threads?.all()?.wordIn(value)

    var focused by mutableStateOf(false)
        private set

    private class Opening(
        val connection: Connected,
        val target: SuggestionTarget,
        val project: String?,
        var word: Word,
        var draft: Draft,
    ) {
        var known: KnownNames? = null
        var fromMenu = false
        var inserting: String? = null
        var attaching: Suggestion? = null
        /** What the list has of the files, below the threads. */
        var files: Suggestions? = null
    }

    @Volatile private var open: Opening? = null
    var suggestions by mutableStateOf<Suggestions?>(null)
        private set

    val preparingConversation
        get() = open?.attaching != null

    var appActions: Map<String, () -> Unit> = emptyMap()
        set(value) {
            val changed = field.keys != value.keys
            field = value
            if (changed) open?.takeIf { it.word.sign == '/' }?.let(::showCommands)
        }

    private var commandJob: Job? = null
    private var fileJob: Job? = null
    private var referenceJob: Job? = null
    @Volatile private var nextStart = machine.clock.markNow()

    /** A sign that waits for the focus, without which nothing is listed. */
    private var begun: Char? = null

    /** Writes the sign that lists the files of the project, or the skills, once in the box. */
    fun begin(sign: Char) {
        begun = sign
        if (focused) writeBegun()
    }

    /** Android can hide the keyboard before resizing and recreating the activity. */
    var hiddenAtSize: IntSize? = null

    private var browsing = false

    fun browseFiles() {
        browsing = true
        begun = '@'
        writeBegun()
    }

    private fun writeBegun() {
        val sign = begun ?: return
        begun = null
        dismissChoice()
        replace(value.selection.min, value.selection.max, "$sign", " ")
        val read = open ?: return
        if (sign == '/' && read.word.sign == '/') {
            read.fromMenu = true
            showCommands(read)
        }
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

    /** The saved prompts, which a slash lists too. */
    var prompts by mutableStateOf(emptyList<SavedPrompt>())

    var showSkillsInSlash = true
        set(show) {
            if (field == show) return
            field = show
            val read = open ?: return
            if (read.word.sign == '/' && read.inserting == null) showCommands(read)
        }

    private val listed
        get() =
            machine.connection?.let { connection -> target(connection)?.let { connection to it } }

    val listsFiles
        get() = listed?.second?.files != null

    val listsSkills
        get() = listed?.let { (connection, target) -> hasSkills(connection, target) } == true

    private fun hasSkills(connection: Connected, target: SuggestionTarget) =
        target.agent != null &&
            (SKILLS in connection.features || reportsCommands(connection, target))

    private fun reportsCommands(connection: Connected, target: SuggestionTarget) =
        (target.files is FileTarget.Session || target.custom(connection)) &&
            target.agent != null &&
            machine.agents.agent(connection, target.agent)?.commands == true

    fun focus(active: Boolean) {
        focused = active
        if (active) {
            hiddenAtSize = null
            writeBegun()
        }
        if (!active) {
            composition = null
            machine.dictation.committed(this)
            fileJob?.cancel()
            dismiss()
        }
    }

    fun dismiss() {
        browsing = false
        open = null
        suggestions = null
        referenceJob?.cancel()
        commandJob?.cancel()
    }

    private fun dismissChoice() {
        if (open?.inserting != null || open?.attaching != null) dismiss()
    }

    private fun live(connection: Connected, word: Word): SuggestionTarget? {
        if (!focused && (!browsing || word.listsNames)) return null
        if (!editable() || !machine.scope.isActive || machine.connection !== connection) return null
        val current =
            target(connection)
                ?: if (canOfferSecret(word)) {
                    val epoch = machine.link.directory.snapshot.value.cursor?.epoch ?: return null
                    SuggestionTarget(FileTarget.Project(NO_FOLDER), null, epoch)
                } else return null
        if (current.files == null && word.sign != '/') return null
        return when (word.sign) {
            ':' -> current.takeIf { it.agent != null && SKILL_TEXT in connection.features }
            '/' ->
                current.takeIf {
                    appActions.isNotEmpty() ||
                        prompts.isNotEmpty() ||
                        hasSkills(connection, it) ||
                        canOfferSecret(word)
                }
            else -> current
        }
    }

    private fun current(read: Opening) =
        open === read &&
            draft === read.draft &&
            project() == read.project &&
            live(read.connection, read.word) == read.target &&
            wordOf(value) == read.word

    fun validate() {
        val read = open ?: return
        if (!current(read)) {
            fileJob?.cancel()
            dismiss()
        }
    }

    private fun replaceDraft(
        next: Draft,
        replaced: TextRange? = null,
        cursor: Int? = null,
        spoken: Boolean = false,
    ) {
        val before = draft
        if (next.text != before.text && temporary.isNotEmpty()) {
            val names = next.text.temporaryNames()
            temporary = temporary.filter { it.name in names }
        }
        insertion = null
        if (local != null) local.draft = next else machine.drafts.replace(key, next, replaced)
        if (!spoken) machine.dictation.edited(this, before, cursor)
        if (next.empty) onEmpty()
    }

    /** Takes a [next] draft with words from elsewhere, and lets a dictation into it go on. */
    fun put(next: Draft) = replaceDraft(next)

    fun writes(to: DraftKey) = local == null && key == to

    fun applyDictation(next: Draft, replaced: TextRange, selected: TextRange, undoable: Boolean) {
        val before = draft
        val original = value.selection
        dismiss()
        replaceDraft(next, replaced, spoken = true)
        if (draft !== next && !(draft.empty && next.empty)) return
        if (undoable && before.text != next.text) {
            val end = replaced.max + next.text.length - before.text.length
            insertion = Insertion(before, original, draft, TextRange(replaced.min, end))
        }
        selection = selected
        composition = null
    }

    /** Takes what the input method is composing as it is. */
    fun finishComposing() {
        if (composition == null) return
        composition = null
        machine.dictation.committed(this)
    }

    fun edit(
        text: String,
        puttingBack: Boolean = false,
        replaced: TextRange? = null,
        command: String? = draft.command,
        cursor: Int? = null,
    ) {
        if (!editable()) return
        invalidatePicker()
        val next = draft.edit(text, limit, puttingBack, replaced, command)
        replaceDraft(next, replaced?.takeIf { next.text == text }, cursor)
    }

    val secretsAllowed
        get() = local == null && key.request == null

    val sideChat
        get() = key.session?.startsWith(SIDE_CHAT_PREFIX) == true

    val supportsSecrets
        get() = !sideChat && machine.connection?.features?.contains(MESSAGE_SECRETS) == true

    fun literalPaste(text: String) {
        val now = value
        insert(Paste(now.selection.min, now.selection.max, text, now.text), text)
    }

    var temporary by mutableStateOf(emptyList<MessageSecret>())
        private set

    private var attempted: Pair<Draft, String>? = null

    fun messageKey(sent: Draft): String {
        attempted
            ?.takeIf { it.first === sent }
            ?.let {
                return it.second
            }
        val id = java.util.UUID.randomUUID().toString()
        attempted = sent to id
        return id
    }

    fun takeSecrets(values: List<MessageSecret>, sent: Draft, id: String) {
        temporary = values
        attempted = sent to id
    }

    fun clearSecrets() {
        temporary = emptyList()
        attempted = null
    }

    var review by mutableStateOf<KeyReview?>(null)
        private set

    val pastedKey
        get() = review?.chosen

    fun secretTextProblem(): String? {
        if (!secretsAllowed || temporary.isEmpty() && "🔒" !in draft.text) return null
        val names = draft.text.temporaryNames()
        if (temporary.size != names.size || temporary.any { it.name !in names })
            return "Add the secret value again or remove its lock before sending."
        val message = draft.message
        if (temporary.any { it.value in message || it.value in it.name })
            return "Remove the secret value from the message or change the secret before sending."
        return null
    }

    fun secretProblem(unavailable: Boolean = false): String? =
        when {
            review != null -> "Review the secrets before sending."
            temporary.isNotEmpty() && (!supportsSecrets || unavailable) ->
                "Temporary secrets need an idle connected session on an updated server."
            else -> secretTextProblem()
        }

    private fun folderForSecret() =
        project()?.takeIf {
            machine.link.directory.snapshot.value.project(it)?.withoutFolder == false
        }

    fun addSecret(editing: MessageSecret? = null) {
        if (!secretsAllowed || review != null || !editable()) return
        val now = value
        val start =
            if (editing == null) now.selection.min else now.text.lockStart(editing.name) ?: return
        val end = editing?.let { start + secretReference(it.name).length } ?: now.selection.max
        val item =
            PastedKey(
                folderForSecret(),
                0,
                editing?.name.orEmpty(),
                editing?.value.orEmpty(),
                !supportsSecrets,
            )
        dismiss()
        review = KeyReview(Paste(start, end, "", now.text), listOf(item), editing)
    }

    fun type(next: TextFieldValue) = applyInput(value, next)

    fun replaceText(text: String): Boolean {
        if (review != null || !editable()) return false
        val before = value.copy(selection = TextRange(0, draft.text.length))
        applyInput(before, TextFieldValue(text, TextRange(text.length)))
        return true
    }

    private fun applyInput(before: TextFieldValue, next: TextFieldValue) {
        if (review != null) return
        val paste = pasteBetween(before, next)
        if (paste != null && next.composition == null && editable()) {
            if (secretsAllowed) {
                val found = reviewKeys(paste, folderForSecret(), !supportsSecrets)
                if (found != null) {
                    dismiss()
                    review = found
                    return
                }
            }
            if (attachPaste(paste.text)) return
        }
        if (paste != null && paste.into.needsLockSpace(paste.start, paste.text.first())) {
            val at = paste.start
            return change(
                TextFieldValue(
                    next.text.replaceRange(at, at, " "),
                    TextRange(next.selection.end + 1),
                    next.composition?.let { TextRange(it.start + 1, it.end + 1) },
                )
            )
        }
        change(next)
    }

    private fun attachPaste(text: String): Boolean {
        if (text.length < 80) return false
        val shown = attachmentTarget() ?: return false
        if (shown.connection == null || !shown.agent.files || machine.closing()) return false
        if (
            text.codePointCount(0, text.length) <= 5000 &&
                text.lineSequence().take(81).count() <= 80
        )
            return false
        val file = pastedFile(text)
        if (
            UploadChip(file).rejection(draft.chips, shown.agent, machine.lastAttachmentLimits) !=
                null
        )
            return false
        attach(shown, listOf(file), emptyList())
        return draft.chips.size > shown.draft.chips.size
    }

    fun putIn(chip: UploadChip, range: TextRange? = null) {
        val text = chip.pasted ?: return
        if (!editable() || machine.drafts.sending(key) || chip !in draft.chips) return
        val current = value
        val at =
            when {
                range == null -> current.selection
                range.max <= current.text.length -> range
                else -> TextRange(current.selection.end)
            }
        val next = current.text.replaceRange(at.min, at.max, text)
        change(TextFieldValue(next, TextRange(at.min + text.length)), puttingBack = true)
        if (draft.text == next) remove(draft, chip)
    }

    fun projectVariables(id: String) =
        machine.link.directory.snapshot.value.project(id)?.variables.orEmpty()

    fun dismissReview() {
        if (review?.saving != true) review = null
    }

    fun removeKey(shown: PastedKey, literal: Boolean = false) {
        val batch = review ?: return
        if (batch.saving) return
        shown.removed = true
        shown.literal = literal
        batch.chosen = null
        if (batch.active.isEmpty()) {
            if (
                batch.editing == null &&
                    !literal &&
                    batch.items.size == 1 &&
                    batch.paste.text.lines().count { it.isNotBlank() } <= 1
            )
                dismissReview()
            else finishReview(batch)
        }
    }

    fun conflict(item: PastedKey): Boolean {
        val batch = review ?: return false
        if (batch.earlier(item) != null) return true
        if (item.replace || item.saved) return false
        return temporary.any { it !== batch.editing && it.name == item.name } ||
            item.project?.let { item.name in projectVariables(it) } == true
    }

    fun canStore(batch: KeyReview) =
        !batch.saving &&
            batch.active.all {
                it.valid &&
                    !conflict(it) &&
                    (if (it.folder) it.project != null && it.project == folderForSecret()
                    else supportsSecrets)
            } &&
            batch.count(temporary) <= 8

    fun storeKey(shown: PastedKey) {
        val batch = review ?: return
        if (shown !in batch.active || !canStore(batch)) return
        val connection = machine.connection
        if (connection == null) {
            shown.error = "Connect to the machine and retry."
            return
        }
        batch.saving = true
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                for (item in batch.active) {
                    if (!item.folder || item.saved) continue
                    val project = item.project ?: return@launch
                    val guarded = !item.replace && MESSAGE_SECRETS in connection.features
                    val result =
                        machine.actions.write(connection) {
                            saveSecret(project, item.name, item.value, guarded)
                        }
                    if (result !is SessionResult.Success) {
                        batch.chosen = item
                        item.error =
                            "Could not save the secret. Check the folder and name, then retry."
                        return@launch
                    }
                    item.saved = true
                }
                finishReview(batch)
            } finally {
                batch.saving = false
            }
        }
    }

    private fun finishReview(batch: KeyReview) {
        if (review !== batch) return
        val refs = batch.render()
        val next =
            temporary.filter { old ->
                old !== batch.editing && batch.active.none { it.name == old.name }
            } + batch.active.filterNot { it.folder }.map { MessageSecret(it.name, it.value) }
        review = null
        insert(batch.paste, refs)
        val names = draft.text.temporaryNames()
        temporary = next.filter { it.name in names }
        attempted = null
    }

    private fun insert(paste: Paste, text: String) {
        val current = value
        val unchanged = current.text == paste.into
        val start = if (unchanged) paste.start else current.selection.min
        val end = if (unchanged) paste.end else current.selection.max
        val leading = if (current.text.needsLockSpace(start, text.firstOrNull())) " " else ""
        val trailing =
            if (text.needsLockSpace(text.length, current.text.getOrNull(end))) " " else ""
        change(
            TextFieldValue(
                current.text.replaceRange(start, end, leading + text + trailing),
                TextRange(start + leading.length + text.length),
            )
        )
    }

    fun change(
        next: TextFieldValue,
        puttingBack: Boolean = false,
        command: String? = draft.command,
    ) {
        if (!editable()) return
        val previous = value
        if (next.text != previous.text) {
            val replaced =
                previous.selection.takeIf { !it.collapsed && next.replacesSelectionOf(previous) }
            edit(next.text, puttingBack, replaced, command, next.selection.end)
            if (draft.text != next.text) {
                if (composition != null && next.composition == null) {
                    composition = null
                    machine.dictation.committed(this)
                }
                return dismiss()
            }
        }
        selection = next.selection
        composition = next.composition
        if (composition == null && machine.dictation.committed(this)) return
        if (local != null) return
        if (previous.text == next.text && previous.selection == next.selection) return
        dismissChoice()
        val word = wordOf(next) ?: return dismiss()
        val connection = machine.connection ?: return dismiss()
        val target = live(connection, word) ?: return dismiss()
        val old = open
        if (
            old != null &&
                old.connection === connection &&
                old.target == target &&
                old.project == project() &&
                old.word.sign == word.sign
        ) {
            val sameQuery = old.word.start == word.start && old.word.query == word.query
            if (sameQuery || word.listsNames) {
                if (word.start != old.word.start) old.fromMenu = false
                old.word = word
                old.draft = draft
                if (!sameQuery) showCommands(old)
                return
            }
        } else {
            val files = browsing && !word.listsNames
            dismiss()
            browsing = files
        }
        val before = suggestions
        referenceJob?.cancel()
        val read = Opening(connection, target, project(), word, draft)
        open = read
        if (word.listsNames) {
            loadCommands(read)
        } else if (threads != null && word.sign == '@') {
            val isLong =
                word.query.codePointCount(0, word.query.length) >
                    ProtocolLimits.MAX_FIND_QUERY_LENGTH
            if (!isLong && word.query.none { it.space() }) read.files = before.narrowed(word.query)
            showThreads(read)
            if (read.files != null && fileJob?.isActive != true)
                fileJob = machine.scope.launch { search() }
        } else if (
            word.query.codePointCount(0, word.query.length) > ProtocolLimits.MAX_FIND_QUERY_LENGTH
        ) {
            suggestions =
                if (word.sign == '#') Suggestions(PULLS_TITLE, message = "No pull request matches.")
                else Suggestions(FILES_TITLE, message = "No file matches.")
        } else {
            suggestions =
                when {
                    word.sign == '#' -> Suggestions(PULLS_TITLE, loading = true)
                    ':' in word.query -> Suggestions(FILES_TITLE, loading = true)
                    else -> before.narrowed(word.query)
                }
            if (fileJob?.isActive != true) fileJob = machine.scope.launch { search() }
        }
    }

    private fun showThreads(read: Opening) {
        val threads = threads?.all().orEmpty()
        val rows = threads.rows(read.word.query, System.currentTimeMillis())
        suggestions = withThreads(rows, read.files)
    }

    /** Looks again when a thread came, went or got another name while the list is open. */
    fun threadsChanged() {
        val read = open ?: return
        val shown = suggestions?.takeIf { it.title == THREADS_TITLE } ?: return
        val names = shown.rows.filter { it.kind == SuggestionKind.THREAD }.map { it.insertion }
        val threads = threads?.all().orEmpty()
        val now = threads.rows(read.word.query, System.currentTimeMillis()).map { it.insertion }
        if (names.toSet() == now.toSet()) return
        showThreads(read)
        suggestions?.after(shown)
    }

    private fun showFiles(read: Opening, files: Suggestions) {
        val before = suggestions
        if (before?.title != THREADS_TITLE) {
            suggestions = files.after(before)
            return
        }
        read.files = files
        val threads = before.rows.filter { it.kind == SuggestionKind.THREAD }
        suggestions = withThreads(threads, files).after(before)
    }

    private fun loadCommands(read: Opening) {
        read.known = null
        showCommands(read)
        commandJob =
            machine.scope.launch {
                if (!current(read)) return@launch
                do {
                    val known = known(read.connection, read.target)
                    if (!current(read)) return@launch
                    val before = suggestions
                    read.known = known
                    showCommands(read)
                    if (before != null) suggestions?.after(before)
                    if (!read.target.custom(read.connection)) return@launch
                    delay(1500)
                } while (current(read))
            }
    }

    private fun canOfferSecret(word: Word) =
        secretsAllowed &&
            word.sign == '/' &&
            (word.query.isNotEmpty() || supportsSecrets) &&
            "secret".startsWith(word.query)

    private fun showCommands(read: Opening) {
        val known = read.known
        val names =
            when {
                known != null ->
                    known.matches(prompts, read.word, showSkillsInSlash || read.fromMenu)
                read.word.query.isEmpty() ||
                    read.word.sign == ':' ||
                    hasSkills(read.connection, read.target) ->
                    Suggestions(SKILLS_TITLE, loading = true)
                else -> null
            }
        val actions =
            if (read.word.sign == '/') actionRows(appActions.keys, read.word.query) else emptyList()
        suggestions =
            if (actions.isEmpty()) names
            else
                Suggestions(
                    SKILLS_TITLE,
                    actions + names?.rows.orEmpty(),
                    loading = known == null,
                    failure = names?.failure,
                )
        if (canOfferSecret(read.word)) {
            val add = Suggestion(SuggestionKind.COMMAND, "/secret", "", "Add secret")
            suggestions =
                Suggestions(
                    SKILLS_TITLE,
                    suggestions?.rows.orEmpty().filterNot { it.label == add.label } + add,
                )
        }
    }

    private fun SuggestionTarget.custom(connection: Connected) =
        ACP_OFFERS in connection.features && agent?.startsWith("acp") == true

    private suspend fun known(connection: Connected, target: SuggestionTarget) = coroutineScope {
        val session = (target.files as? FileTarget.Session)?.id
        if (target.custom(connection) && target.agent != null) {
            val agent = target.agent
            val result =
                machine.actions.setup(
                    connection,
                    acpOffers(agent, target.files, target.model),
                ) {
                    true
                }
            val name = machine.agents.agent(connection, agent)?.displayName ?: agent
            val list = (result as? SessionResult.Success)?.value?.commands?.commands.orEmpty()
            val rows = list.map {
                val about = listOfNotNull(name, it.description ?: it.hint).joinToString(" · ")
                it.copy(description = about, canInsertText = false)
            }
            return@coroutineScope KnownNames(
                rows.filter { it.skill },
                rows,
                (result as? SessionResult.Failure)?.message,
                null,
            )
        }
        val skills =
            if (target.agent == null || target.files == null || SKILLS !in connection.features) null
            else async { machine.actions.skills(connection, target.agent, target.files) }
        val commands =
            if (session == null || !reportsCommands(connection, target)) null
            else async { machine.actions.commands(connection, session) }
        val listed = skills?.await()
        val reported = commands?.await()
        val inventory = (reported as? SessionResult.Success)?.value
        val codex = target.agent == "codex" && inventory?.known == true
        val names = inventory?.commands.orEmpty().map { it.copy(canInsertText = false) }
        val ordered = if (codex) names.sortedBy { it.name } else names
        val lookup = (listed as? SessionResult.Success)?.value
        val local = lookup?.skills.orEmpty()
        val readable =
            local
                .filter { it.canInsertText && SKILL_TEXT in connection.features }
                .mapTo(HashSet()) { it.name }
        val visible = if (codex) ordered.filter { it.skill } else local
        KnownNames(
            visible.map { it.copy(canInsertText = it.name in readable) },
            ordered,
            listOf(listed, reported).firstNotNullOfOrNull {
                (it as? SessionResult.Failure)?.message
            },
            lookup?.localFailure,
        )
    }

    private suspend fun search() {
        while (true) {
            delay(-nextStart.elapsedNow())
            val read = open ?: return
            if (!current(read) || read.word.listsNames || suggestions?.loading != true) return
            val files = read.target.files ?: return
            val query = read.word.query
            if (read.word.sign == '#' || ':' in query) {
                nextStart = machine.clock.markNow() + 150.milliseconds
                referenceJob =
                    machine.scope.launch {
                        if (read.word.sign == '#') {
                            val result = machine.pullRows(read.connection, files, query)
                            if (current(read)) showFiles(read, result)
                        } else
                            machine.modelRows(read.connection, query) {
                                if (current(read)) showFiles(read, it)
                            }
                    }
                return
            }
            var paths = suggestions.narrowed(query)
            var extra = Suggestions(FILES_TITLE, loading = true)
            fun update() {
                if (!current(read) || read.attaching != null) return
                val loading = paths.loading || extra.loading
                val rows = extra.rows + paths.rows
                val failure = paths.failure ?: extra.failure
                val message = if (rows.isEmpty() && !loading) failure ?: "No matches." else null
                showFiles(
                    read,
                    Suggestions(
                        FILES_TITLE,
                        rows,
                        message,
                        incomplete = paths.incomplete,
                        loading = loading,
                        failure = failure,
                    ),
                )
            }
            if (query.isNotEmpty()) {
                referenceJob =
                    machine.scope.launch {
                        machine.referenceRows(
                            read.connection,
                            files,
                            read.project,
                            mission(),
                            query,
                        ) {
                            extra = it
                            update()
                        }
                    }
            }
            val result =
                machine.actions.files(
                    read.connection,
                    files,
                    query,
                    folders = COMPOSER_REFERENCES in read.connection.features,
                ) {
                    if (open !== read || !nextStart.hasPassedNow()) return@files false
                    nextStart = machine.clock.markNow() + 150.milliseconds
                    true
                }
            if (open !== read) continue
            if (result == null || !current(read) || read.attaching != null) return
            paths =
                when (result) {
                    is SessionResult.Failure ->
                        Suggestions(FILES_TITLE, message = result.message, failure = result.message)
                    is SessionResult.Success -> result.value.matches()
                }
            if (query.isEmpty()) showFiles(read, paths) else update()
            return
        }
    }

    fun pick(shown: Suggestions, row: Suggestion, asText: Boolean = shown.insertOnly) {
        val read = open ?: return
        if (shown !== suggestions || row !in shown.rows || !current(read)) return
        val conversation = row.conversation
        if (conversation != null) {
            if (!conversation.current(machine))
                return referenceFailed("The connection changed. Search again.")
            if (conversation.attach) return attachConversation(read, row, conversation)
        }
        if (row.kind == SuggestionKind.ACTION) {
            val action = appActions[row.label] ?: return dismiss()
            val next = draft.text.with(read.word, row)
            dismiss()
            change(next)
            dismiss()
            if (draft.text == next.text) action()
            return
        }
        if (asText) {
            val name = row.textSkill ?: return
            return readSkill(read, name)
        }
        val word = read.word
        dismiss()
        if (row.kind == SuggestionKind.COMMAND && row.label == "/secret") {
            change(
                TextFieldValue(draft.text.removeRange(word.start, word.end), TextRange(word.start))
            )
            addSecret()
            return
        }
        change(
            draft.text.with(word, row),
            command = if (row.kind == SuggestionKind.COMMAND) row.label else draft.command,
        )
    }

    fun retry(shown: Suggestions) {
        val read = open ?: return
        if (shown !== suggestions || shown.failure == null || !current(read)) return
        if (!read.word.listsNames) {
            val row = read.attaching
            if (row?.conversation != null) return attachConversation(read, row, row.conversation)
            referenceJob?.cancel()
            showFiles(read, Suggestions(shown.title, loading = true))
            fileJob?.cancel()
            fileJob = machine.scope.launch { search() }
            return
        }
        val name = read.inserting
        if (name == null) loadCommands(read) else readSkill(read, name)
    }

    private fun referenceFailed(reason: String) {
        suggestions = Suggestions(FILES_TITLE, message = reason, failure = reason)
    }

    private fun attachConversation(
        read: Opening,
        row: Suggestion,
        source: ConversationSource,
    ) {
        referenceJob?.cancel()
        read.attaching = row
        val target = attachmentTarget()
        if (target == null || !target.agent.files)
            return referenceFailed("The agent cannot take a file now.")
        if (machine.closing()) return referenceFailed(CLOSING)
        val next = draft.text.with(read.word, row)
        val range = TextRange(read.word.start, read.word.end)
        val edited = draft.edit(next.text, limit, replaced = range)
        if (edited.attempted != null || edited.overfull)
            return referenceFailed("The message would be too long.")
        val waiting = Suggestions(FILES_TITLE, message = "Attaching conversation…", loading = true)
        suggestions = waiting
        commandJob =
            machine.scope.launch {
                fun eligible() = suggestions === waiting && current(read) && current(target)
                val result = source.uploadTo(machine, target, row, ::eligible)
                if (!eligible()) return@launch
                if (!source.current(machine))
                    return@launch referenceFailed("The connection changed. Try again.")
                when (result) {
                    is SessionResult.Failure -> referenceFailed(result.message)
                    is SessionResult.Success -> {
                        val after = edited.withChips(edited.chips + UploadChip(result.value))
                        replaceDraft(after, range)
                        if (draft !== after) return@launch referenceFailed("The draft is busy.")
                        invalidatePicker()
                        dismiss()
                        moveCaret(next.selection.end)
                    }
                }
            }
    }

    private fun readSkill(read: Opening, name: String) {
        val agent = read.target.agent ?: return
        val files = read.target.files ?: return
        if (SKILL_TEXT !in read.connection.features || machine.drafts.sending(key)) return
        val caret = value.selection
        val waiting = Suggestions(SKILLS_TITLE, message = "Reading skill…", loading = true)
        read.inserting = name
        suggestions = waiting
        commandJob =
            machine.scope.launch {
                if (suggestions !== waiting) return@launch
                if (!current(read)) return@launch dismiss()
                val result = machine.actions.skillText(read.connection, agent, files, name)
                if (suggestions !== waiting) return@launch
                if (!current(read) || value.selection != caret || machine.drafts.sending(key))
                    return@launch dismiss()
                when (result) {
                    is SessionResult.Failure -> skillFailed(result.message)
                    is SessionResult.Success -> insertBody(read, result.value)
                }
            }
    }

    private fun skillFailed(message: String) {
        suggestions = Suggestions(SKILLS_TITLE, message = message, failure = message)
    }

    private class Insertion(
        val before: Draft,
        val selection: TextRange,
        val after: Draft,
        val range: TextRange,
    )

    private var insertion: Insertion? = null

    private fun insertBody(read: Opening, body: String) {
        val word = read.word
        val result = draft.text.replacing(word, body)
        val range = TextRange(word.start, word.end)
        val next = draft.edit(result.text, ProtocolLimits.MAX_MESSAGE_LENGTH, replaced = range)
        if (next.attempted != null || next.overfull)
            return skillFailed("This skill would make the message longer than 100,000 characters.")
        val caret = value.selection
        replaceDraft(next, range)
        if (draft !== next) return skillFailed("The draft is busy. Try again.")
        invalidatePicker()
        dismiss()
        moveCaret(result.selection.end)
        insertion = Insertion(read.draft, caret, next, TextRange(word.start, result.selection.end))
    }

    fun undoInsertion(): Boolean {
        val edit = insertion ?: return false
        if (!editable() || draft !== edit.after || (local == null && machine.drafts.sending(key)))
            return false
        dismiss()
        invalidatePicker()
        replaceDraft(edit.before, edit.range)
        selection = edit.selection
        composition = null
        return true
    }
}
