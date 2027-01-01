package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import io.github.wilsonwan.whaleshark.protocol.*
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal const val SIDE_CHAT_PREFIX = "side-chat:"

/** With a [request], the words are kept separately from ordinary messages. */
internal data class DraftKey(val machine: String, val session: String?, val request: String? = null)

internal class ReturnedMessage(
    val text: String,
    val chips: List<UploadChip>,
    val previous: String?,
    val item: String?,
)

internal fun pictureNote(name: String, note: String) =
    Excerpt(ExcerptKind.COMMENTS, "Browser picture", "$name · $note")

internal class Draft(
    val text: String = "",
    val attempted: Int? = null,
    attachments: List<Attachment> = emptyList(),
    val chips: List<UploadChip> = attachments.map(::UploadChip),
    val excerpts: List<Excerpt> = emptyList(),
    val returned: ReturnedMessage? = null,
    val uncertainRemoval: Boolean = false,
    command: String? = null,
) {
    val command = text.pickedCommand(command)

    val attachments
        get() = chips.mapNotNull { it.ready }

    fun withChips(next: List<UploadChip>) =
        Draft(
            text,
            attempted,
            chips = next,
            command = command,
            excerpts = excerpts,
            returned = returned,
            uncertainRemoval = uncertainRemoval,
        )

    /** Without [joined], the same words stay twice while the person writes a comment on them. */
    fun withExcerpts(next: List<Excerpt>, joined: Boolean = true) =
        Draft(
            text,
            attempted,
            chips = chips,
            excerpts = if (joined) next.distinctExcerpts() else next,
            command = command,
            returned = returned,
            uncertainRemoval = uncertainRemoval,
        )

    /** What goes to the agent. */
    val message
        get() =
            (excerpts +
                    chips.mapNotNull { chip ->
                        if (chip.gone) null else chip.pageNote?.let { pictureNote(chip.name, it) }
                    })
                .with(text, command)

    /** Whether the excerpts leave no room for the [text]. */
    val overfull
        get() =
            (excerpts.isNotEmpty() || chips.any { it.pageNote != null }) &&
                message.let { it.codePointCount(0, it.length) } > ProtocolLimits.MAX_MESSAGE_LENGTH

    fun edit(
        value: String,
        limit: Int,
        puttingBack: Boolean = false,
        replaced: TextRange? = null,
        command: String? = this.command,
    ): Draft {
        val count = value.codePointCount(0, value.length)
        val kept = returned?.takeIf {
            when {
                it.text.isEmpty() || value == text -> true
                replaced != null && replaced.max > text.length - it.text.length -> false
                text.startsWith(value) -> false
                else -> value.endsWith("\n\n${it.text}")
            }
        }
        if (count <= limit)
            return Draft(
                value,
                chips = chips,
                excerpts = excerpts,
                returned = kept,
                command = command,
            )
        val keep = puttingBack || text.codePointCount(0, text.length) > limit
        return Draft(
            if (keep) value else text,
            count,
            chips = chips,
            excerpts = excerpts,
            command = if (keep) command else this.command,
            returned = if (keep) kept else returned,
        )
    }

    fun warning(subject: String, limit: Int) = attempted?.let {
        String.format(
            Locale.US,
            "%s are limited to %,d characters. You entered %,d.",
            subject,
            limit,
            it,
        )
    }

    val empty
        get() = text.isEmpty() && attempted == null && chips.isEmpty() && excerpts.isEmpty()

    val sendable
        get() =
            attempted == null &&
                !overfull &&
                chips.all { it.ready != null || it.availableOnPhone } &&
                validMessage(
                    text,
                    chips.isNotEmpty() ||
                        excerpts.any {
                            it.comment != null ||
                                it.kind == ExcerptKind.COMMENTS && it.text.isNotBlank()
                        },
                ) &&
                validAttachments(chips.mapNotNull { it.saved?.attachment })

    fun attachmentProblem(agent: Agent?): String? =
        when {
            chips.any { it.gone } -> "Reattach or remove the missing files."
            chips.any { it.state is ChipState.Preparing } -> "Preparing attachments"
            chips.any {
                !it.availableOnPhone &&
                    (it.state is ChipState.Waiting || it.state is ChipState.Uploading)
            } -> "Waiting for uploads"
            chips.any { it.state is ChipState.Failed } -> "Remove the attachments that failed"
            !validAttachments(chips.mapNotNull { it.saved?.attachment }) ->
                "Check attachment sizes, duplicates and the 100 attachment limit."
            chips.any { !it.gone && !agent.takes(it.kind) } -> INCOMPATIBLE
            else -> null
        }

    fun append(other: Draft, item: String? = null, previous: String? = null): Draft {
        val kept = attachments.map { it.id }
        val added = other.chips.filterNot { it.ready?.id in kept }
        return Draft(
            listOf(if (item == null) text.trimEnd() else text, other.text)
                .filter { it.isNotEmpty() }
                .joinToString("\n\n"),
            chips = chips + added,
            command = if (text.isBlank()) other.command else command,
            excerpts = (excerpts + other.excerpts).distinctExcerpts(),
            returned =
                if (item != null) ReturnedMessage(other.text, added, previous, item)
                else other.returned,
            uncertainRemoval = uncertainRemoval || other.uncertainRemoval,
        )
    }

    fun saved() =
        SavedText(
            text,
            chips.mapNotNull { it.saved },
            excerpts,
            chips.mapNotNull { if (it.saved == null) it.pasted else null },
            chips.mapNotNull { it.interrupted },
            uncertainRemoval,
            returned?.let {
                ReturnedWords(
                    hideKeys(it.text).length,
                    it.chips.mapNotNull { chip -> chip.ready?.id },
                    it.previous,
                    it.item,
                )
            },
            command = command,
        )
}

/** An earlier message that the box changes: one that was [sent], or one that waits in the queue. */
private data class Edited(
    val id: String,
    val sent: Boolean,
    val original: Draft? = null,
    val revision: Long? = null,
)

/** The words and files of a sent message, to send them again. */
internal fun ItemContent.User.asDraft() =
    Draft(text, chips = attachments.map { UploadChip(it, again = true) })

/** What the person wrote and has not sent, on every connection. [files] keeps it on the phone. */
internal class Drafts(
    private val files: DraftFiles? = null,
    val automations: AutomationForms = AutomationForms(),
    val outbox: Outbox = Outbox(),
    private val storage: CoroutineDispatcher = Dispatchers.IO,
) {
    val copies
        get() = files?.copies

    fun proofFile(machine: String, session: String, item: String) = files?.let {
        ProofDraftFile(it.proofs(machine).resolve(draftFileName(DraftKey(session, item))), storage)
    }

    suspend fun forgetProofs(machine: String) =
        withContext(storage) {
            files?.proofs(machine)?.deleteRecursively()
        }

    val answers = HalfAnswers()
    val work = HalfWork()
    val forge = io.github.wilsonwan.whaleshark.forge.ForgeWork()
    private var entries by mutableStateOf<Map<DraftKey, Draft>>(emptyMap())
    val warnings = mutableStateMapOf<DraftKey, String>()
    val notes = mutableStateMapOf<DraftKey, String>()
    private val empty = Draft()
    private var origins by mutableStateOf<Map<DraftKey, Origin>>(emptyMap())
    private var edits by mutableStateOf<Map<DraftKey, Edited>>(emptyMap())

    /** What stood in the box when the person began to change an earlier message there. */
    private var asides by mutableStateOf<Map<DraftKey, Draft>>(emptyMap())
    private val later = mutableStateMapOf<DraftKey, List<KeptMessage>>()

    private fun hidden(key: DraftKey) = warnings[key]?.startsWith(HIDDEN_IN_DRAFT) == true

    fun kept(key: DraftKey) = later[key].orEmpty()

    fun keepComparison(key: DraftKey, draft: Draft): KeptMessage? {
        val rows = kept(key)
        if (key.session != null || !canEdit(key) || this[key] !== draft || rows.size >= MAX_KEPT)
            return null
        val at = maxOf(System.currentTimeMillis(), (rows.firstOrNull()?.at ?: 0) + 1)
        val message = KeptMessage(at, draft.saved(), hidden(key))
        later[key] = listOf(message) + rows
        this[key] = Draft()
        return message
    }

    fun finishComparison(key: DraftKey, row: KeptMessage, restore: Boolean = false) {
        if (key.session != null || row !in kept(key)) return
        if (restore) {
            if (!canEdit(key) || !this[key].empty) return
            val next = row.body.draft()
            this[key] = next
            if (this[key] !== next) return
            restoreWarning(key, row.hidden)
        }
        val rows = kept(key) - row
        if (rows.isEmpty()) later.remove(key) else later[key] = rows
    }

    fun offersLater(key: DraftKey) = key.session != null && key.request == null && canEdit(key)

    private val saving = Mutex()

    suspend fun exchange(key: DraftKey, pick: KeptMessage? = null): String? {
        val current = this[key]
        val rows = kept(key)
        if (!offersLater(key) || (pick != null && pick !in rows)) return "Message unavailable"
        if (pick == null && rows.size >= MAX_KEPT) return KEPT_FULL
        if (current.chips.any { it.saved == null })
            return "Finish uploads or remove failed files first."
        val body = current.saved()
        val keep = body.text.isNotEmpty() || body.files.isNotEmpty() || body.excerpts.isNotEmpty()
        if (!keep && pick == null) return null
        val next = rows.filterNotTo(mutableListOf()) { it == pick }
        if (keep) {
            val at = maxOf(System.currentTimeMillis(), (rows.firstOrNull()?.at ?: 0) + 1)
            next.add(0, KeptMessage(at, body, hidden(key)))
        }
        val replacement = pick?.body?.draft() ?: Draft()
        val hidden = pick?.hidden == true
        if (key !in entries && !canReserve(key) && oldestAvailable() == null)
            return "All draft slots are busy. Try again."
        changeKept(key, next, replacement, hidden)?.let {
            return it
        }
        this[key] = replacement
        restoreWarning(key, hidden)
        return null
    }

    suspend fun removeKept(key: DraftKey, row: KeptMessage) = changeKept(key, kept(key) - row)

    suspend fun undoRemoval(key: DraftKey, row: KeptMessage): String? {
        if (kept(key).size >= MAX_KEPT) return KEPT_FULL
        return changeKept(key, (kept(key) + row).sortedByDescending { it.at })
    }

    private suspend fun changeKept(
        key: DraftKey,
        next: List<KeptMessage>,
        replacement: Draft = this[key],
        hidden: Boolean = hidden(key),
    ): String? {
        if (!offersLater(key)) return "Message unavailable"
        if (!writeNow(key, replacement, hidden, next))
            return "Could not save kept messages on this device."
        if (next.isEmpty()) later.remove(key) else later[key] = next
        return null
    }

    suspend fun saveExcerpt(key: DraftKey, excerpt: Excerpt): String? {
        if (protected(key)) return "Message unavailable"
        if (key !in entries && !canReserve(key) && oldestAvailable() == null)
            return "All draft slots are busy. Try again."
        val draft = this[key]
        val replacement = draft.withExcerpts(draft.excerpts + excerpt)
        if (!writeNow(key, replacement, warnings[key] == HIDDEN_IN_DRAFT, kept(key)))
            return "Could not save the message on this device."
        add(key, replacement)
        return null
    }

    private suspend fun writeNow(
        key: DraftKey,
        replacement: Draft,
        hidden: Boolean,
        next: List<KeptMessage>,
        source: String? = movedFrom[key],
    ): Boolean {
        if (files != null) {
            reserved += key
            try {
                saving.withLock {
                    val saved = savedDraft(key, replacement, hidden, next).copy(movedFrom = source)
                    if (key.session == null) {
                        val starts = toSave().filterKeys { it.session == null } + (key to saved)
                        withContext(storage) { saveStarts(files, starts) }
                    } else {
                        withContext(storage) { files.write(saved) }
                        written += key to saved
                    }
                }
            } catch (_: IOException) {
                return false
            } finally {
                reserved -= key
            }
        }
        return true
    }

    private var handledAnswers by mutableStateOf(emptyList<AnswerKey>())

    fun markHandled(answer: AnswerKey): Boolean {
        if (answer in handledAnswers) return false
        handledAnswers = (handledAnswers + answer).takeLast(MOST_REQUESTS)
        return true
    }

    private val restored = mutableSetOf<DraftKey>()
    private var written = emptyMap<DraftKey, SavedDraft>()

    /** Whether a message for a new session is being written, on any connection. */
    val writesNew
        get() = entries.any { (key, draft) -> key.session == null && !draft.empty }

    private val movedFrom = mutableMapOf<DraftKey, String>()
    private val returnedMessages = mutableMapOf<DraftKey, String>()

    fun returned(key: DraftKey, message: String) = returnedMessages[key] == message

    suspend fun saveCurrent(key: DraftKey, returned: String? = null): Boolean {
        snapshotFlow { reserved(key) }.first { !it }
        if (returned != null) returnedMessages[key] = returned
        return writeNow(key, this[key], hidden(key), kept(key))
    }

    fun canMoveText(from: DraftKey, to: DraftKey) = from != to && !protected(from) && canEdit(to)

    suspend fun moveText(
        from: DraftKey,
        to: DraftKey,
        uploads: Map<UploadChip, Attachment> = emptyMap(),
        extra: List<Excerpt> = emptyList(),
    ) {
        if (!canMoveText(from, to)) return
        fun failed() {
            notes[from] = "Could not save the moved draft. Free up space and try again."
            notes[to] = "Your draft is still in the old session. It could not be saved here."
        }
        if (from in edits) {
            finishReplacement(from)
            if (!saveCurrent(from)) {
                failed()
                return
            }
            snapshotFlow { canMoveText(from, to) }.first { it }
        }
        val before = this[from]
        val copied = mutableMapOf<UploadChip, Attachment>()
        for (chip in before.chips) {
            val uploaded = uploads[chip] ?: continue
            if (
                uploaded.id != chip.ready?.id &&
                    validAttachments(this[to].attachments + copied.values + uploaded)
            )
                copied[chip] = uploaded
        }
        val remaining = before.chips.filterNot { it in copied }
        val files = remaining.isNotEmpty()
        val note = "Uploaded files stayed in the old draft."
        if (
            before.text.isEmpty() &&
                before.excerpts.isEmpty() &&
                copied.isEmpty() &&
                extra.isEmpty()
        ) {
            if (files) notes[to] = note
            return
        }
        val rest = Draft(chips = remaining)
        if (!rest.empty && to !in entries && !canReserve(to)) return
        val warning = warnings[from]
        val source = draftFileName(from)
        val destination =
            this[to].append(
                Draft(
                    before.text,
                    excerpts = (before.excerpts + extra).distinctExcerpts(),
                    command = before.command,
                    attachments = copied.values.toList(),
                )
            )
        reserved += from
        try {
            if (!writeNow(to, destination, hidden(to), kept(to), source)) {
                failed()
                return
            }
        } finally {
            reserved -= from
        }
        movedFrom[to] = source
        this[from] = rest
        add(to, destination)
        if (files) notes[to] = note else notes.remove(to)
        if (warning != null) warnings[to] = warning
    }

    suspend fun savedProofs(machine: String): Set<String> =
        withContext(storage) {
            files?.proofs(machine)?.list().orEmpty().filter { it.endsWith(".json") }.toSet()
        }

    fun unsentMessageCount(machine: String, savedProofs: Set<String> = emptySet()): Int {
        val messages =
            messagePlaces(machine).sumOf { key ->
                if (
                    key.request?.startsWith("proof ") == true &&
                        key.session != null &&
                        draftFileName(DraftKey(key.session, key.request.removePrefix("proof "))) in
                            savedProofs
                )
                    return@sumOf 0
                val writing =
                    listOfNotNull(entries[key], asides[key], questions[key]?.draft).count {
                        !it.empty
                    }
                writing + kept(key).size + outbox[key].count { it.state != UnsentState.TAKEN }
            }
        return messages + answers.writtenCount(machine) + savedProofs.size
    }

    private fun messagePlaces(machine: String) =
        (entries.keys + questions.keys + asides.keys + later.keys + outbox.places(machine)).filter {
            it.machine == machine
        }

    fun sideQuestions(machine: String) =
        questions.keys.filter {
            it.machine == machine && it.session?.startsWith(SIDE_CHAT_PREFIX) == true
        }

    fun waitingSessions(machine: String) =
        messagePlaces(machine)
            .filter { it.request == null }
            .mapNotNull { it.session?.removePrefix(SIDE_CHAT_PREFIX)?.substringBefore('\n') }
            .distinct()

    fun unsentText(key: DraftKey) = ordinary(key).text.takeIf { it.isNotBlank() }

    fun origin(key: DraftKey) = origins[key]

    /** Whether [key] has what the phone kept, which no one has looked at since the app started. */
    fun restored(key: DraftKey) = key in restored

    fun settle(key: DraftKey) {
        restored -= key
    }

    fun forgetOrigin(key: DraftKey) {
        settle(key)
        origins -= key
    }

    fun belongsTo(key: DraftKey, origin: Origin) {
        if (origins[key] != origin) origins += key to origin
    }

    /** The queued message that the draft of [key] changes, or null when it is a new message. */
    fun edits(key: DraftKey) = edits[key]?.takeIf { !it.sent }?.id

    /** The sent message whose place the draft of [key] takes, or null. */
    fun replaces(key: DraftKey) = edits[key]?.takeIf { it.sent }?.id

    fun editRevision(key: DraftKey) = edits[key]?.revision

    fun savedEdit(key: DraftKey, entry: String, saved: Draft, revision: Long?) {
        val edit = edits[key] ?: return
        if (!edit.sent && edit.id == entry)
            edits += key to edit.copy(original = saved, revision = revision)
    }

    /**
     * Whether an earlier message can take the place of the draft of [key], which is kept meanwhile.
     */
    fun canEdit(key: DraftKey) = key !in edits && !protected(key)

    fun beginEdit(
        key: DraftKey,
        id: String,
        draft: Draft,
        sent: Boolean = false,
        original: Draft? = if (sent) null else draft,
        revision: Long? = null,
    ): Boolean {
        val aside = this[key]
        entries -= key
        this[key] = draft
        if (this[key] !== draft) {
            entries += key to aside
            return false
        }
        if (!aside.empty) asides += key to aside
        edits += key to Edited(id, sent, original, revision)
        return true
    }

    /** Brings back what stood in the box before the edit, after what is there now. */
    fun endEdit(key: DraftKey) {
        edits -= key
        val aside = asides[key] ?: return
        asides -= key
        add(key, this[key].append(aside))
    }

    /** Ends the change of an earlier message, and forgets the changed words. */
    fun dropEdit(key: DraftKey) {
        this[key] = Draft()
        endEdit(key)
    }

    fun editChanges(key: DraftKey): Draft {
        val draft = this[key]
        val original = edits[key]?.original ?: return draft
        return Draft(
            text = if (draft.text == original.text) "" else draft.text,
            chips = draft.chips - original.chips.toSet(),
            command = draft.command,
            excerpts = draft.excerpts - original.excerpts.toSet(),
        )
    }

    fun unchangedEdit(key: DraftKey, draft: Draft = this[key]): Boolean {
        val original = edits[key]?.original ?: return false
        return draft.text == original.text &&
            draft.chips == original.chips &&
            draft.excerpts == original.excerpts
    }

    fun finishReplacement(key: DraftKey) {
        if (unchangedEdit(key)) dropEdit(key) else endEdit(key)
    }

    private fun ordinary(key: DraftKey) = if (key in edits) asides[key] ?: empty else this[key]

    private fun setOrdinary(key: DraftKey, draft: Draft) {
        if (key !in edits) add(key, draft)
        else {
            val previous = ordinary(key)
            if (draft.text != previous.text)
                for (chip in previous.chips) if (chip in draft.chips)
                    chip.followEdit(previous.text, draft.text, null)
            if (draft.empty) asides -= key else asides += key to draft
        }
    }

    /** Adds [draft] to what the person writes, and not to an earlier message they change. */
    fun giveBack(key: DraftKey, draft: Draft, item: String? = null, previous: String? = null) {
        setOrdinary(key, ordinary(key).append(draft, item, previous))
    }

    fun returnedMessage(key: DraftKey) = ordinary(key).returned

    /** Takes out again what [giveBack] added, unless the person changed its words. */
    fun takeBack(key: DraftKey) {
        val now = ordinary(key)
        val added = now.returned ?: return
        val rest =
            if (added.text.isEmpty()) now.text
            else now.text.removeSuffix(added.text).removeSuffix("\n\n")
        val remaining =
            Draft(
                rest,
                chips = now.chips - added.chips.toSet(),
                excerpts = now.excerpts,
                command = now.command,
                uncertainRemoval = now.uncertainRemoval,
            )
        setOrdinary(key, remaining)
    }

    suspend fun cleanCopies() {
        val storageFiles = copies ?: return
        val keep = outbox.copies().toMutableSet()
        for ((key, draft) in written) {
            if (
                draft.edits == null &&
                    draft.files.any { it.local != null } &&
                    outbox[key].any { it.content == this[key].saved() }
            )
                this[key] = Draft()
            keep.addAll(draft.files.mapNotNull { it.local })
            keep.addAll(draft.aside?.files.orEmpty().mapNotNull { it.local })
            keep.addAll(draft.kept.flatMap { it.body.files }.mapNotNull { it.local })
        }
        withContext(storage) { storageFiles.clean(keep) }
    }

    suspend fun load() {
        val kept = withContext(storage) { files?.read() }.orEmpty()
        for (saved in kept) if (saved.kept.isNotEmpty()) later[saved.key] = saved.kept
        written = kept.associateBy { it.key }
        val back = kept.filter { it.key !in entries }
        entries =
            back
                .associate { saved ->
                    val pending =
                        saved.question?.takeIf {
                            it.length in 0..saved.text.length && it.count in 0..saved.excerpts.size
                        }
                    if (pending != null) {
                        questions[saved.key] =
                            Question(
                                Draft(
                                    saved.text.take(pending.length),
                                    excerpts = saved.excerpts.take(pending.count),
                                ),
                                pending.key,
                            )
                    }
                    val length = pending?.length ?: 0
                    saved.key to
                        SavedText(
                                if (length > 0) saved.text.drop(length + 1) else saved.text,
                                saved.files,
                                saved.excerpts.drop(pending?.count ?: 0),
                                saved.pending,
                                saved.interrupted,
                                saved.uncertainRemoval,
                                saved.returned,
                                saved.command,
                            )
                            .draft(queued = saved.edits != null)
                }
                .filterValues { !it.empty } + entries
        edits =
            back
                .mapNotNull { saved ->
                    val original = if (saved.unchangedEdit) entries[saved.key] else null
                    val edited =
                        saved.edits?.let {
                            Edited(it, sent = false, original = original, revision = saved.revision)
                        } ?: saved.replaces?.let { Edited(it, sent = true, original = original) }
                    edited?.let { saved.key to it }
                }
                .toMap() + edits
        asides =
            back.mapNotNull { saved -> saved.aside?.let { saved.key to it.draft() } }.toMap() +
                asides
        origins =
            back.mapNotNull { it.origin?.let { origin -> it.key to origin } }.toMap() + origins
        handledAnswers =
            (kept.flatMap { it.handledAnswers } + handledAnswers).takeLast(MOST_REQUESTS)
        for (draft in back) {
            draft.movedFrom?.let { movedFrom[draft.key] = it }
            draft.returnedMessage?.let { returnedMessages[draft.key] = it }
        }
        restored += back.map { it.key }
        for (draft in back) restoreWarning(draft.key, draft.hidden)
        val sources = back.associateBy { draftFileName(it.key) }
        for (destination in back) {
            val from = sources[destination.movedFrom ?: continue]?.key ?: continue
            if (!canEdit(from) || !canMoveText(from, destination.key)) continue
            val before = this[from]
            if (before.text.isEmpty() && before.excerpts.isEmpty()) continue
            if (
                destination.text.endsWith(before.text) &&
                    (destination.excerpts + before.excerpts).distinctExcerpts() ==
                        destination.excerpts
            ) {
                this[from] = Draft(chips = before.chips)
                saveCurrent(from)
            }
        }
    }

    private fun restoreWarning(key: DraftKey, hidden: Boolean) {
        val warning =
            listOfNotNull(
                HIDDEN_IN_DRAFT.takeIf { hidden },
                UNCERTAIN_REMOVAL.takeIf { this[key].uncertainRemoval },
            )
        if (warning.isEmpty()) warnings.remove(key) else warnings[key] = warning.joinToString(" ")
    }

    private data class Question(val draft: Draft, val id: String?) {
        fun saved() = id?.let {
            SavedQuestion(it, hideKeys(draft.text).length, draft.excerpts.size)
        }
    }

    private val questions = mutableStateMapOf<DraftKey, Question>()

    fun questionId(key: DraftKey) = questions[key]?.id

    fun beginQuestion(key: DraftKey, written: Draft, id: String? = null) {
        questions[key] = Question(written, id)
        this[key] = Draft()
    }

    private fun withQuestion(key: DraftKey, draft: Draft): Draft {
        val question = questions[key]?.draft ?: return draft
        return Draft(
            listOf(question.text, draft.text).filter { it.isNotEmpty() }.joinToString("\n"),
            excerpts = question.excerpts + draft.excerpts,
        )
    }

    fun finishQuestion(key: DraftKey, accepted: Boolean) {
        if (!accepted) {
            val combined = withQuestion(key, this[key])
            this[key] = combined.withExcerpts(combined.excerpts)
        }
        questions.remove(key)
    }

    val background = DraftSaving()

    /** Saves each change from here on, shortly after it was made. Call it after [load]. */
    suspend fun keep() {
        val files = files ?: return
        background.keep(snapshotFlow(::toSave)) {
            saving.withLock {
                val next = toSave()
                withContext(storage) { save(files, next) }
            }
        }
    }

    private fun toSave() =
        (entries.keys + questions.keys + asides.keys + later.keys + handledAnswers.map { it.box })
            .filter { it.request == null }
            .associateWith { key ->
                savedDraft(key, this[key], hidden(key), kept(key))
            }
            .filterValues {
                !it.empty ||
                    it.aside != null ||
                    it.kept.isNotEmpty() ||
                    it.handledAnswers.isNotEmpty()
            }

    private fun savedDraft(
        key: DraftKey,
        draft: Draft,
        hidden: Boolean,
        kept: List<KeptMessage>,
    ): SavedDraft {
        val current = withQuestion(key, draft)
        val body = current.saved()
        val (text, files, excerpts, pending) = body
        return SavedDraft(
            key,
            text,
            origins[key],
            files,
            hidden = hidden,
            pending = pending,
            interrupted = body.interrupted,
            edits = edits(key),
            revision = editRevision(key),
            unchangedEdit = unchangedEdit(key, current),
            excerpts = excerpts,
            aside = asides[key]?.saved(),
            replaces = replaces(key),
            kept = kept,
            uncertainRemoval = draft.uncertainRemoval,
            returned = body.returned,
            command = body.command,
            handledAnswers = handledAnswers.filter { it.box == key },
            movedFrom = movedFrom[key],
            returnedMessage = returnedMessages[key],
            question = questions[key]?.saved(),
        )
    }

    private fun saveStarts(files: DraftFiles, starts: Map<DraftKey, SavedDraft>) {
        val changed = starts.filter { (key, draft) -> written[key] != draft }
        files.stageStarts(changed.values)
        written += changed
        files.finishExchange()
    }

    private fun save(files: DraftFiles, next: Map<DraftKey, SavedDraft>) {
        var failure: IOException? = null
        try {
            saveStarts(files, next.filterKeys { it.session == null })
        } catch (error: IOException) {
            failure = error
        }
        for (key in written.keys - next.keys) {
            if (key.session == null && failure != null) continue
            try {
                files.delete(key)
                written -= key
            } catch (error: IOException) {
                failure = error
            }
        }
        for ((key, draft) in next) {
            if (key.session == null || written[key] == draft) continue
            try {
                files.write(draft)
                written += key to draft
            } catch (error: IOException) {
                failure = error
            }
        }
        failure?.let { throw it }
    }

    /** The connection of the new session written last, or null. */
    fun newestStart() = entries.keys.lastOrNull { it.session == null }?.machine

    /**
     * Waits until nothing else fills the box, and says [why] above it, as a warning or a note. A
     * draft that [replaces] a sent message goes on doing so when it can.
     */
    suspend fun giveBack(
        key: DraftKey,
        draft: Draft,
        why: String,
        failed: Boolean = true,
        replaces: String? = null,
        answer: AnswerKey? = null,
    ) {
        snapshotFlow { reserved(key) }.first { !it }
        if (answer != null && !markHandled(answer)) return
        if (replaces == null || !canEdit(key) || !beginEdit(key, replaces, draft, sent = true))
            giveBack(key, draft)
        (if (failed) warnings else notes)[key] = why
    }

    fun dropDeleted(machine: String, directory: DirectorySnapshot) {
        if (directory.cursor == null) return
        val deleted =
            directory.entities.values.firstNotNullOfOrNull {
                (it.data as? EntityData.Machine)?.deletedSession
            }
        for (key in entries.keys + questions.keys + asides.keys + later.keys) {
            val session =
                key.session?.removePrefix(SIDE_CHAT_PREFIX)?.substringBefore('\n') ?: continue
            val project = origins[key]?.project
            if (key.machine != machine || protected(key) || directory.session(session) != null)
                continue
            if (
                session == deleted ||
                    project != null && EntityKey("project", project) !in directory.entities
            ) {
                questions.remove(key)
                later.remove(key)
                dropAside(key)
                this[key] = Draft()
                endEdit(key)
            }
        }
    }

    private fun dropAside(key: DraftKey) {
        asides[key]?.chips?.forEach(UploadChip::discard)
        asides -= key
    }

    private val newEdits = mutableMapOf<String, Long>()

    fun editVersion(key: DraftKey) = newEdits[key.machine] ?: 0L

    fun protected(key: DraftKey) = reserved(key) || sending(key) || starts.any { it.protects(key) }

    private val starts = mutableStateListOf<Start>()
    private var reserved by mutableStateOf(emptySet<DraftKey>())
    private var sending by mutableStateOf(emptySet<DraftKey>())

    private val reservedSlots
        get() = reserved.count { it !in entries }

    fun reserved(key: DraftKey) = key in reserved

    fun sending(key: DraftKey) = key in sending

    fun beginSend(key: DraftKey) {
        sending += key
    }

    fun finishSend(key: DraftKey) {
        sending -= key
    }

    fun canReserve(key: DraftKey) =
        key !in entries &&
            !reserved(key) &&
            !sending(key) &&
            entries.size + reservedSlots < MOST_DRAFTS &&
            starts.none { it.protects(key) }

    fun reserve(key: DraftKey): Boolean {
        if (!canReserve(key)) return false
        reserved += key
        return true
    }

    fun release(key: DraftKey, recovery: Draft?) {
        reserved -= key
        if (recovery != null) this[key] = recovery
    }

    inner class Start(private val source: DraftKey) : AutoCloseable {
        @Volatile private var destination: DraftKey? = null

        init {
            starts.add(this)
        }

        fun created(id: String) {
            destination = DraftKey(source.machine, id)
        }

        fun protects(key: DraftKey) = key == source || key == destination

        override fun close() {
            starts.remove(this)
        }
    }

    operator fun get(key: DraftKey) = entries[key] ?: empty

    fun removeMachine(id: String) {
        questions.keys.removeAll { it.machine == id }
        later.keys.removeAll { it.machine == id }
        answers.removeMachine(id)
        work.removeMachine(id)
        automations.removeMachine(id)
        forge.removeMachine(id)
        outbox.removeMachine(id)
        asides.keys.filter { it.machine == id }.forEach(::dropAside)
        entries
            .filterKeys { it.machine == id }
            .values
            .forEach { it.chips.forEach(UploadChip::discard) }
        entries = entries.filterKeys { it.machine != id }
        origins = origins.filterKeys { it.machine != id }
        edits = edits.filterKeys { it.machine != id }
        movedFrom.keys.removeAll { it.machine == id }
        returnedMessages.keys.removeAll { it.machine == id }
        handledAnswers = handledAnswers.filterNot { it.machine == id }
        restored.removeAll { it.machine == id }
        warnings.keys.removeAll { it.machine == id }
        notes.keys.removeAll { it.machine == id }
        newEdits.remove(id)
    }

    private fun oldestAvailable() = entries.keys.firstOrNull { !protected(it) }

    operator fun set(key: DraftKey, draft: Draft) = replace(key, draft, null)

    /** By connection, who is told what stood in a box before words from elsewhere came in. */
    val onAdded = mutableMapOf<String, (DraftKey, Draft) -> Unit>()

    private fun add(key: DraftKey, draft: Draft) {
        val before = this[key]
        this[key] = draft
        onAdded[key.machine]?.invoke(key, before)
    }

    fun replace(key: DraftKey, draft: Draft, replaced: TextRange?) {
        if (reserved(key)) return
        val next = entries - key
        val updated =
            when {
                draft.empty -> next
                next.size + reservedSlots >= MOST_DRAFTS -> {
                    val oldest = oldestAvailable() ?: return
                    next.getValue(oldest).chips.forEach(UploadChip::discard)
                    next - oldest + (key to draft)
                }
                else -> next + (key to draft)
            }
        if (draft.empty) {
            movedFrom.remove(key)
            returnedMessages.remove(key)
            if (hidden(key)) warnings.remove(key)
        }
        if (draft.uncertainRemoval && key !in warnings) warnings[key] = UNCERTAIN_REMOVAL
        val previous = this[key]
        if (draft.text != previous.text) notes.remove(key)
        for (chip in previous.chips) {
            if (chip !in draft.chips) chip.discard()
            else if (replaced != null || draft.text != previous.text)
                chip.followEdit(previous.text, draft.text, replaced)
        }
        if (key.session == null) newEdits[key.machine] = editVersion(key) + 1
        entries = updated
    }
}

internal const val MOST_DRAFTS = 100
internal const val HIDDEN_IN_DRAFT =
    "A key in this message was not kept. Add it again before you send it."

private const val MAX_KEPT = 20
private const val KEPT_FULL = "You can keep up to 20 messages in this session."
