package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.PAUSED_REFUSAL
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

internal val EntityData.Session.running
    get() = state == SessionState.WORKING || state == SessionState.NEEDS_YOU

internal val EntityData.Session.canCompact
    get() = archivedAt == null && !running && state != SessionState.IDLE && hold == null

internal fun Agent.offers() =
    permissionModes
        .filter { it.mode != PermissionMode.AUTO || it.enforcedBy == ModeEnforcer.AGENT }
        .distinctBy { it.mode }
        .sortedBy { it.mode }

/** A message of another session keeps no place, as a changed one is the person's own. */
internal fun QueueEntry.editsInPlace(connection: Connected) =
    QUEUE_EDITS in connection.features && from == null

internal val Agent.displayName
    get() =
        name.oneLine().takeUnless { text ->
            text.all { it.isWhitespace() || it in hiddenCharacters }
        } ?: id

internal enum class SendAction(val label: String, val delivery: Delivery?) {
    SEND("Send", null),
    STEER("Send now", Delivery.STEER),
    QUEUE("Send when done", Delivery.QUEUE),
    INSTEAD("Send when done", Delivery.QUEUE),
    SAVE("Save", null),
}

internal fun SendAction.preferred(connection: Connected?, waitForEnd: Boolean) =
    if (
        this == SendAction.STEER &&
            waitForEnd &&
            connection?.features?.contains(SavedSettings.FEATURE) == true
    )
        SendAction.INSTEAD
    else this

internal fun EntityData.Session.sendAction(agent: Agent?) =
    when {
        !running -> SendAction.SEND
        queue == null -> null
        agent?.steer == true -> SendAction.STEER
        else -> SendAction.QUEUE
    }

internal enum class Operation {
    UNQUEUE,
    SEND,
    AGAIN,
    GO_ON,
    STOP,
    MODE,
    MODEL,
    AGENT,
    COMPACT,
}

internal class ComposerState(
    override val machine: MachineSessions,
    val id: String,
    epoch: String?,
) : Dictated {
    /** Null while the session is only known from the list of the last time. */
    var epoch by mutableStateOf(epoch)
        private set

    /** Goes on with the list that the server sent. */
    fun follow(epoch: String) {
        this.epoch = epoch
    }

    private val key = DraftKey(machine.machineId, id)
    override var cleanUpFailure by mutableStateOf<String?>(null)
    override val reserved
        get() = machine.drafts.reserved(key)

    /** The order of the queued messages and what was removed from them. */
    val waiting = WaitingState(this)

    val folderRecovery = FolderRecovery(this)

    /** The messages of the session that wait on this phone. */
    val held = HeldState(this)

    /** Whether a queued message can be changed in the box now. */
    val canEdit
        get() = !dictating && machine.drafts.canEdit(key)

    val canRecover
        get() = !dictating && editing == null && replacing == null && machine.drafts.canReserve(key)

    /** The queued message that is being changed in the box, by its id. */
    val editing
        get() = machine.drafts.edits(key)

    /** The sent message whose place the next one takes, by its id. */
    val replacing
        get() = machine.drafts.replaces(key)

    private var failedEdit: Draft? = null
    private var retryRevision by mutableStateOf<Long?>(null)

    val editConflict
        get() = retryRevision != null

    /** Whether the box should take the focus as soon as it can. */
    var wantsFocus by mutableStateOf(false)

    override var draft: Draft
        get() = machine.drafts[key]
        set(value) {
            machine.drafts[key] = value
        }

    /** Puts [text] into the message box, after what is there. */
    fun suggest(text: String): Boolean {
        val written = draft
        val proposed =
            written.edit(
                listOf(written.text.trimEnd(), text)
                    .filter { it.isNotEmpty() }
                    .joinToString("\n\n"),
                ProtocolLimits.MAX_MESSAGE_LENGTH,
            )
        input.put(proposed)
        return draft === proposed && proposed.attempted == null
    }

    /**
     * Puts words from elsewhere beside the message, and the person in the box to write about them.
     */
    fun ask(excerpt: Excerpt) {
        if (reserved || sending) return
        input.put(draft.withExcerpts(draft.excerpts + excerpt))
        wantsFocus = true
    }

    override val input: MessageInput =
        MessageInput(
            machine,
            key,
            { !reserved && !(dictating && conversation != null) && !savingDraft },
            { session()?.agent },
            { place?.project },
            offlineTarget = {
                if (shown || besides)
                    session()?.let {
                        SuggestionTarget(FileTarget.Session(id), it.agent, epoch.orEmpty())
                    }
                else null
            },
            mission = { session()?.takeIf { it.ofProject && it.coordinates }?.mission?.id },
            go = { machine.place = SessionPlace(id, it.item, it.seq, mark = true) },
        ) { connection ->
            epoch?.let { epoch ->
                live(connection)?.let {
                    SuggestionTarget(FileTarget.Session(id), it.agent, epoch, it.choice.model)
                }
            }
        }

    var copyPoint by mutableStateOf<String?>(null)
    val modelSheet = AgentSheetState()
    var expansion by mutableStateOf<State<Float>?>(null)

    private var pending by mutableStateOf(emptySet<Operation>())

    val savingDraft
        get() = sending && (editing == null || held.changes)

    override val sending
        get() = busy(Operation.SEND)

    fun busy(operation: Operation) =
        if (operation == Operation.SEND) machine.drafts.sending(key) else operation in pending

    private var error by mutableStateOf<String?>(null)
    var choiceFailure by mutableStateOf<String?>(null)
        private set

    override var failure: String?
        get() = error ?: held.failure ?: machine.drafts.warnings[key]
        set(value) {
            tooOldToSwitch = false
            if (value == null) machine.drafts.warnings.remove(key)
            note = null
            error = value
        }

    /** What became of the words in the box, where nothing failed. */
    var note: String?
        get() = machine.drafts.notes[key]
        private set(value) {
            if (value == null) machine.drafts.notes.remove(key)
            else machine.drafts.notes[key] = value
        }

    fun warnOfLostReply(warning: String) {
        machine.drafts.warnings[key] = warning
    }

    var request by mutableStateOf<PendingRequest?>(null)
    val files = TogetherAnswers(this)

    /** Whether the person answered here and has neither written nor left since. */
    var answered by mutableStateOf(false)
        private set

    fun noteAnswered() {
        if (machine.composer === this) answered = true
    }

    fun forgetAnswered() {
        answered = false
    }

    /** The message that travels from the box to its place in the conversation, or null. */
    var sent by mutableStateOf<Sent?>(null)

    override var conversation by mutableStateOf<VoiceConversation?>(null)

    /** Counts the messages a voice conversation sent, so that the timeline can go to its end. */
    var spokenSent by mutableIntStateOf(0)

    override val shown
        get() = machine.composer === this && machine.selected.value == id

    override val place
        get() =
            session()
                ?.takeIf { it.archivedAt == null }
                ?.let { DictationPlace(it.project, it.agent) }

    /** How many places show its request beside its own page. */
    private var places = 0

    /** Whether its request can be answered somewhere while another session is open. */
    val besides
        get() = places > 0

    /** Lets its request be answered at one more place until the returned function is called. */
    fun showBeside(): () -> Unit {
        places++
        var left = false
        return {
            if (!left) {
                left = true
                places--
                if (!besides && machine.composer !== this) request?.leave()
            }
        }
    }

    fun live(connection: Connected): EntityData.Session? =
        if ((shown || besides) && machine.connection === connection) session() else null

    /** The session's suggested next prompt, while the box is empty and the session waits. */
    fun prediction(session: EntityData.Session): String? {
        val text = session.suggestion ?: return null
        val waiting =
            !session.running &&
                session.request == null &&
                session.hold == null &&
                session.archivedAt == null
        val empty =
            draft.empty && replacing == null && !dictating && !reserved && conversation == null
        return text.takeIf { waiting && empty && machine.dismissedPredictions[id] != session.turn }
    }

    /** Puts [text] in the box to edit, without sending it. */
    fun acceptPrediction(text: String) {
        input.change(TextFieldValue(text, TextRange(text.length)))
    }

    /** Hides the session's suggestion until it suggests again after another turn. */
    fun dismissPrediction(session: EntityData.Session) {
        machine.dismissedPredictions[id] = session.turn
    }

    fun session(): EntityData.Session? {
        val snapshot = machine.shownDirectory()
        if (snapshot.cursor?.epoch != epoch) return null
        return snapshot.session(id)?.data as? EntityData.Session
    }

    /** A message that takes the place of a sent one ends the running turn, so it never waits. */
    fun nextAction(session: EntityData.Session, agent: Agent?) =
        if (epoch == null || replacing != null) SendAction.SEND else session.sendAction(agent)

    /** Without a [connection] the message waits on this phone, and so does a change to one. */
    fun send(
        connection: Connected?,
        sent: Draft,
        agent: String,
        action: SendAction,
        away: Boolean = false,
        accepted: (() -> Unit)? = null,
    ): Boolean {
        val entry = editing
        if (input.secretProblem(action != SendAction.SEND || replacing != null) != null)
            return false
        if (sending || (entry != null) != (action == SendAction.SAVE)) return false
        if (machine.missions.pauses.holding(id)?.holds == true) {
            failure = PAUSED_REFUSAL
            return false
        }
        fun ready(row: EntityData.Session) =
            !row.move.blocksWriting &&
                (entry != null ||
                    (!row.worktreeBlocked ||
                        action == SendAction.SEND &&
                            replacing == null &&
                            row.restoreHint(connection) != null) &&
                        !folderRecovery.blocked &&
                        folderRecovery.repeat == null) &&
                !dictating &&
                !reserved &&
                row.agent == agent &&
                draft === sent &&
                sent.sendable
        if (entry != null && !held.changes) {
            val revision = retryRevision ?: machine.drafts.editRevision(key)
            fun eligible(row: EntityData.Session) =
                editing == entry &&
                    ready(row) &&
                    sent.chips.all { it.ready != null } &&
                    sent.attachmentProblem(machine.agents.agent(checkNotNull(connection), agent)) ==
                        null
            return connection != null &&
                write(
                    connection,
                    Operation.SEND,
                    ::eligible,
                    sent,
                    agent,
                    action,
                    away = away,
                    onSuccess = {
                        if (draft !== sent) {
                            val savedRevision =
                                if (QUEUE_REVISIONS in connection.features) (revision ?: 0) + 1
                                else revision
                            machine.drafts.savedEdit(key, entry, sent, savedRevision)
                            retryRevision = null
                        }
                    },
                ) {
                    editQueued(
                        id,
                        entry,
                        sent.message,
                        sent.attachments,
                        sent.excerpts.quoteLinks(sent.command),
                        revision,
                    )
                }
        }
        val row = session()?.takeIf(::ready) ?: return false
        if (entry == null && connection != null) {
            if (machine.blocksMessages(row.project, agent)) return false
            val current = machine.agents.agent(connection, agent)
            val required = if (action == SendAction.INSTEAD) SendAction.STEER else action
            if (nextAction(row, current) != required || sent.attachmentProblem(current) != null)
                return false
        }
        input.invalidatePicker()
        machine.dictation.closeFirstTalk(this)
        val secrets = input.temporary
        if (secrets.isNotEmpty()) {
            if (connection == null || row.running) return false
            val messageKey = input.messageKey(sent)
            return write(
                connection,
                Operation.SEND,
                { ready(it) && !it.running },
                away = away,
                onSuccess = {
                    input.clearSecrets()
                    if (draft === sent) stopEditing()
                    machine.unseen.sent(id)
                    accepted?.invoke()
                },
                explain = { "Could not send the protected message. Check the session and retry." },
            ) {
                send(
                    id,
                    sent.message,
                    attachments = sent.attachments,
                    key = messageKey,
                    quotes = sent.excerpts.quoteLinks(sent.command),
                    secrets = secrets,
                )
            }
        }
        val content = sent.saved()
        if (entry != null) {
            val found =
                machine.unsent.replace(id, entry, content) {
                    if (editing == entry) stopEditing()
                }
            if (!found) lostEdit()
        } else {
            val replaces = replacing
            folderRecovery.sentDraft()
            failure = null
            machine.unsent.add(
                id,
                content,
                action.delivery,
                row,
                replaces = replaces,
                accepted = accepted,
            ) {
                machine.moving.sent(id, row.move)
                if (draft === sent) draft = Draft()
                machine.drafts.endEdit(key)
                input.moveCaret(draft.text.length)
            }
            machine.unseen.sent(id)
        }
        return true
    }

    /**
     * Sends the draft as dictation left it, also after the person went to another page. The turn
     * may have started or ended since the press, so [chosen] counts only where it still applies.
     * The [after] is as in [Sent]. False when it could not send.
     */
    fun sendWritten(
        chosen: SendAction,
        accepted: (() -> Unit)? = null,
        after: () -> Long,
    ): Boolean {
        if (chosen == SendAction.SAVE && editing == null) return false
        val session = session() ?: return false
        val connection = machine.connection
        val agent = connection?.let { machine.agents.agent(it, session.agent) }
        val now =
            if (editing != null) SendAction.SAVE else nextAction(session, agent) ?: return false
        val action = if (chosen == SendAction.INSTEAD && now == SendAction.STEER) chosen else now
        val written = draft
        val place = if (shown) after() else null
        val sends =
            send(connection, written, session.agent, action, away = true, accepted = accepted)
        if (sends && place != null) showSent(written, action, place)
        return sends
    }

    fun showSent(draft: Draft, action: SendAction, after: Long) {
        if (action == SendAction.SEND || action == SendAction.STEER)
            sent = Sent(draft.message, after)
    }

    private suspend fun SessionActions.Writes.resend(
        message: ItemContent.User,
        key: String? = null,
    ) =
        send(
            id,
            message.text,
            attachments = message.attachments,
            again = true,
            key = key,
            quotes = message.quotes,
        )

    /** Sends an earlier [message] again as it was, and leaves the draft alone. */
    fun sendAgain(
        connection: Connected,
        message: ItemContent.User,
        key: String? = null,
        sent: () -> Unit = {},
    ) {
        write(connection, Operation.AGAIN, ::canRetry, onSuccess = sent) {
            resend(message, key)
        }
    }

    private fun canRetry(row: EntityData.Session) =
        !row.running && row.archivedAt == null && !row.worktreeBlocked && !folderRecovery.blocked

    private var resumed by mutableStateOf<String?>(null)

    fun resumeEnd(
        session: EntityData.Session,
        snapshot: TimelineSnapshot?,
        directory: DirectorySnapshot = machine.shownDirectory(),
    ): String? {
        if (
            session.state != SessionState.STOPPED ||
                !canRetry(session) ||
                folderRecovery.repeat != null ||
                session.request != null ||
                session.hold != null ||
                session.move.blocksWriting ||
                machine.moving.starting(id) ||
                directory.project(session.project)?.archived == true ||
                !draft.empty ||
                editing != null ||
                replacing != null ||
                reserved ||
                sending ||
                dictating ||
                conversation != null ||
                machine.goingBack(id).busy
        )
            return null
        val project = directory.missionOf(id)?.let { directory.mission(it.mission) }
        if (project?.pausedAt != null || project?.archivedAt != null) return null
        return snapshot?.resumableEnd()?.takeUnless { it == resumed }
    }

    /** Continues a failed turn, or the stopped turn still shown by the Resume button. */
    fun carryOn(connection: Connected, stopped: String? = null) {
        fun history() = machine.timeline.value?.takeIf { it.session == id }?.snapshot?.value
        fun allowed(session: EntityData.Session) =
            if (stopped == null) canRetry(session) else resumeEnd(session, history()) == stopped
        val after = history()?.items?.lastOrNull()?.seq ?: 0
        write(
            connection,
            Operation.AGAIN,
            ::allowed,
            onSuccess = {
                if (stopped != null) {
                    resumed = stopped
                    machine.unseen.sent(id)
                    if (shown) sent = Sent(GO_ON_TEXT, after)
                }
            },
        ) {
            send(id, GO_ON_TEXT, delivery = if (stopped == null) null else Delivery.START)
        }
    }

    /** Lets the session go on by itself when its usage limit ends, or takes that back. */
    fun goOn(connection: Connected, on: Boolean) {
        write(connection, Operation.GO_ON, { !it.running && it.archivedAt == null }) {
            goOn(id, on)
        }
    }

    /** Trusts the session's [project], and sends the [message] again only once it is trusted. */
    fun trustAndSendAgain(connection: Connected, project: String, message: ItemContent.User) {
        fun allowed(session: EntityData.Session) =
            !session.running && session.archivedAt == null && session.project == project
        write(connection, Operation.AGAIN, ::allowed) {
            when (val trusted = setTrust(project, ProjectTrust.TRUSTED)) {
                is SessionResult.Failure -> trusted
                is SessionResult.Success -> resend(message)
            }
        }
    }

    private fun edit(entry: QueueEntry) = edit(entry.id, entry.asDraft(), entry.revision)

    /**
     * Takes the message [entry] to the box, where [stopEditing] or a save ends it. It keeps its
     * place.
     */
    fun edit(entry: String, draft: Draft, revision: Long? = null) {
        if (!canEdit || !machine.drafts.beginEdit(key, entry, draft, revision = revision)) return
        failure = null
        input.moveCaret(draft.text.length)
        wantsFocus = true
    }

    /** Takes a sent [message] to the box, to send it again in its old place. */
    fun editSent(item: String, message: ItemContent.User) {
        if (replacing == item) {
            wantsFocus = true
            return
        }
        if (dictating || machine.drafts.protected(key)) return
        if (replacing != null) machine.drafts.finishReplacement(key)
        val draft = message.asDraft()
        if (!canEdit || !machine.drafts.beginEdit(key, item, draft, sent = true, original = draft))
            return
        failure = null
        input.moveCaret(draft.text.length)
        wantsFocus = true
    }

    fun stopEditing(keep: Boolean = false) {
        failedEdit = null
        retryRevision = null
        if (!keep) draft = Draft()
        failure = null
        machine.drafts.endEdit(key)
        input.moveCaret(draft.text.length)
        machine.unsent.send(id)
    }

    /** Ends the change of a sent message, with what is being dictated into it. */
    fun cancelReplacing() {
        if (conversation == null) machine.dictation.cancel(this)
        stopEditing()
    }

    /** Puts a message that found no other place into the box, without touching a running edit. */
    fun giveBack(message: Draft, why: String) {
        machine.drafts.giveBack(key, message)
        failure = why
    }

    /** Ends a change to a message that left the queue, and keeps what the person changed. */
    fun followQueue(entries: List<QueueEntry>) {
        val entry = editing ?: return
        if (held.changes) return
        val current = entries.find { it.id == entry && it.kind == "follow-up" } ?: return lostEdit()
        if (sendsWhenWritten) return
        val sent = failedEdit ?: return
        val revision = current.revision ?: return
        if (revision <= (retryRevision ?: machine.drafts.editRevision(key) ?: 0)) return
        if (
            draft === sent &&
                current.text == sent.message &&
                current.attachments.map { it.id } == sent.attachments.map { it.id }
        ) {
            if (machine.dictation.deferUntilDone(this) { followQueue(entries) }) return
            stopEditing()
        } else {
            retryRevision = revision
            failure = null
        }
    }

    private fun lostEdit() {
        if (machine.dictation.deferUntilDone(this, ::lostEdit)) return
        draft = machine.drafts.editChanges(key)
        val kept = !draft.empty
        stopEditing(keep = true)
        note =
            "That message is no longer in the queue." +
                if (kept) " Your version is still in the box." else ""
    }

    fun unqueue(connection: Connected, agent: String, entry: QueueEntry, action: QueueAction) {
        if (action == QueueAction.SEND_NOW && folderRecovery.blocked) return
        if (action == QueueAction.EDIT && entry.editsInPlace(connection)) {
            if (waiting.has(connection, entry)) edit(entry)
            return
        }
        val operation = QueueOperation(this, connection, agent, entry, action)
        if (busy(Operation.UNQUEUE) || !operation.eligible()) return
        if (operation.needsDraft && !machine.drafts.reserve(key)) return
        pending += Operation.UNQUEUE
        failure = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                operation.run()
            } finally {
                if (operation.needsDraft) machine.drafts.release(key, operation.recovery)
                if (action == QueueAction.EDIT && operation.recovery != null) {
                    input.moveCaret(draft.text.length)
                    wantsFocus = true
                }
                pending -= Operation.UNQUEUE
            }
        }
    }

    fun stopHolds(session: EntityData.Session, children: List<SessionRow>) = buildMap {
        session.hold?.let { put(id, it) }
        for (child in children) {
            if (child.session.running) child.session.hold?.let { put(child.id, it) }
        }
    }

    fun stop(connection: Connected, holds: Map<String, SessionHold>) {
        fun allowed(session: EntityData.Session) =
            session.running && stopHolds(session, machine.shownDirectory().subagents(id)) == holds
        write(connection, Operation.STOP, ::allowed) { stop(id) }
    }

    fun switch(connection: Connected, mode: PermissionMode) {
        fun offered(session: EntityData.Session): Boolean {
            val list = machine.agents.current(connection) as? SessionResult.Success ?: return false
            val offers = list.value.find { it.id == session.agent }?.offers().orEmpty()
            return session.mode != null && offers.any { it.mode == mode }
        }
        write(connection, Operation.MODE, ::offered) { setMode(id, mode) }
    }

    fun changeModel(
        connection: Connected,
        shown: EntityData.Session,
        choice: ModelChoice,
        acpOptions: Map<String, String>? = null,
        settled: ((SessionResult<Unit>?) -> Unit)? = null,
    ) {
        if (choice == shown.choice && acpOptions == null) {
            settled?.invoke(SessionResult.Success(Unit))
            return
        }
        fun offered(session: EntityData.Session): Boolean {
            if (session.agent != shown.agent || session.choice != shown.choice) return false
            if (acpOptions != null) return ACP_OFFERS in connection.features
            val models = machine.models.offered(connection, session.agent) ?: return false
            return choice.offeredBy(models)
        }
        val accepted =
            write(connection, Operation.MODEL, ::offered, agent = shown.agent, settled = settled) {
                val kept = shown.fast && choice.model == shown.model
                setModel(
                    id,
                    choice.model,
                    choice.level,
                    choice.fast.takeIf { it != kept },
                    choice.ultracode.takeIf { it != shown.ultracode },
                    choice.contextTier.takeIf {
                        it != shown.contextTier || choice.model != shown.model
                    },
                    acpOptions = acpOptions,
                )
            }
        if (!accepted) settled?.invoke(null)
    }

    /**
     * Gives the session to another agent, which reads a record of the conversation so far. The
     * agent starts with its default model, so another [model] is set after the switch.
     */
    fun switchAgent(connection: Connected, from: String, to: String, model: String? = null) {
        fun allowed(session: EntityData.Session) =
            session.agent == from &&
                session.agent != to &&
                session.switchBlock() == null &&
                !machine.offInFolder(session.project, to)
        val offered = machine.models.offered(connection, to).orEmpty()
        val other = model?.takeIf { id -> offered.none { it.id == id && it.default } }
        var switched = false
        write(
            connection,
            Operation.AGENT,
            ::allowed,
            explain = {
                if (switched)
                    "The agent switched, but the model did not change: ${it.displayMessage()}"
                else it.switchFailure(machine.name)
            },
        ) {
            val result = switchAgent(id, to)
            switched = result is SessionResult.Success
            tooOldToSwitch = (result as? SessionResult.Failure)?.code == ErrorCodes.UNKNOWN_METHOD
            if (switched && other != null) setModel(id, other, null) else result
        }
    }

    fun restartBlock(session: EntityData.Session, runningAway: Boolean = false): String? {
        val directory = machine.shownDirectory()
        val project = directory.missionOf(id)?.let { directory.mission(it.mission) }
        return when {
            session.archivedAt != null -> "Unarchive this session first."
            project?.archivedAt != null -> "Unarchive this project first."
            project?.pausedAt != null -> "Resume this project first."
            session.move.blocksWriting || machine.moving.busy(id) -> "Wait for the move to finish."
            session.request != null || session.state == SessionState.NEEDS_YOU ->
                "Answer the open request first."
            session.running || session.hold != null -> "Wait for the agent to finish."
            session.unconfirmedCommands || session.runningBackground.isNotEmpty() ->
                "Wait for background work to finish."
            session.hasRunningSubagents ||
                runningAway ||
                directory.subagents(id).any {
                    it.session.running || it.session.hasRunningSubagents
                } -> "Wait for subagents to finish."
            else -> null
        }
    }

    fun restartAgent(connection: Connected, accepted: () -> Unit) {
        write(
            connection,
            Operation.AGENT,
            { RESTART_AGENT in connection.features && restartBlock(it) == null },
            explain = { if (it.replyLost) it.displayMessage() else it.message },
            onSuccess = accepted,
        ) {
            restartAgent(id)
        }
    }

    fun startAnew(connection: Connected, agent: String, giveSummary: Boolean) {
        write(
            connection,
            Operation.AGENT,
            {
                START_ANEW in connection.features &&
                    it.agent == agent &&
                    it.switchBlock(startAnew = true) == null
            },
            onSuccess = { if (replacing != null) stopEditing(keep = true) },
        ) {
            switchAgent(id, agent, giveSummary)
        }
    }

    var tooOldToSwitch by mutableStateOf(false)
        private set

    var contextFor by mutableStateOf<String?>(null)
        private set

    var compactFailure by mutableStateOf<String?>(null)
        private set

    fun showContext(agent: String?) {
        contextFor = agent
        compactFailure = null
    }

    fun compact(connection: Connected, agent: String) {
        fun allowed(session: EntityData.Session) =
            session.agent == agent &&
                session.canCompact &&
                machine.agents.agent(connection, agent)?.compact == true
        write(connection, Operation.COMPACT, ::allowed, agent = agent) { compact(id) }
    }

    internal suspend fun dispatch(
        connection: Connected,
        eligible: () -> Boolean,
        onLost: (SessionResult.Failure) -> Unit = { warnOfLostReply(it.displayMessage()) },
        call: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ): SessionResult<Unit>? {
        var started = false
        val result =
            try {
                machine.actions.write(connection) {
                    if (!eligible()) return@write null
                    started = true
                    call()
                }
            } catch (cancelled: CancellationException) {
                if (started)
                    onLost(SessionResult.Failure("The connection was lost.", replyLost = true))
                throw cancelled
            }
        if (result is SessionResult.Failure && result.replyLost) onLost(result)
        return result
    }

    private fun write(
        connection: Connected,
        operation: Operation,
        allowed: (EntityData.Session) -> Boolean,
        sent: Draft? = null,
        agent: String? = null,
        action: SendAction? = null,
        explain: (SessionResult.Failure) -> String = { it.displayMessage() },
        away: Boolean = false,
        onSuccess: () -> Unit = {},
        settled: ((SessionResult<Unit>?) -> Unit)? = null,
        call: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ): Boolean {
        fun eligible(): Boolean {
            val session =
                if (away) session().takeIf { machine.connection === connection }
                else live(connection)
            return session != null && !session.move.blocksWriting && allowed(session)
        }
        if (busy(operation) || !eligible()) return false
        val dialog = contextFor
        if (operation == Operation.SEND) {
            input.invalidatePicker()
            machine.dictation.closeFirstTalk(this)
            failedEdit = null
            machine.drafts.beginSend(key)
        } else pending += operation
        if (operation == Operation.COMPACT) compactFailure = null
        val choosing =
            operation == Operation.MODEL ||
                operation == Operation.AGENT ||
                operation == Operation.MODE
        if (choosing) choiceFailure = null
        failure = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var outcome: SessionResult<Unit>? = null
            try {
                val result = dispatch(connection, ::eligible, call = call)
                outcome = result
                if (result is SessionResult.Success) onSuccess()
                if (result is SessionResult.Success && sent != null) {
                    session()?.let { machine.used(connection, it.agent, it.choice) }
                    if (draft === sent) stopEditing()
                }
                val inDialog =
                    operation == Operation.COMPACT && dialog != null && contextFor == dialog
                if (inDialog && result is SessionResult.Success) showContext(null)
                if (result is SessionResult.Failure) {
                    if (!result.replyLost && agent != null) {
                        val current = session()
                        if (current?.agent != agent && (sent == null || current != null))
                            return@launch
                    }
                    if (action == SendAction.SAVE && result.leftQueue(checkNotNull(sent))) {
                        if (editing != null) lostEdit()
                        return@launch
                    }
                    if (inDialog) compactFailure = result.displayMessage()
                    if (!inDialog || result.replyLost) {
                        val problem =
                            if (sent != null) result.sendFailure(sent) else explain(result)
                        failure = problem
                        if (choosing) choiceFailure = problem
                    }
                    if (action == SendAction.SAVE && editing != null) {
                        failedEdit = sent
                        machine.queue.refresh(this@ComposerState, connection)
                    }
                    sent?.let(result::markLost)
                    if (result.code == ErrorCodes.MODE_UNAVAILABLE)
                        machine.agents.refresh(connection)
                }
            } finally {
                if (operation == Operation.SEND) machine.drafts.finishSend(key)
                else pending -= operation
                settled?.invoke(outcome)
            }
        }
        return true
    }
}

private val EntityData.Session.turn
    get() = "$lastActivity\n$suggestion"

/** Why the session cannot go to another agent now, or null. */
internal fun EntityData.Session.switchBlock(startAnew: Boolean = false) =
    when {
        state == SessionState.NEEDS_YOU -> "Answer the open request before switching."
        hold != null -> "An agent holds this session working. Stop it before switching."
        state == SessionState.WORKING ->
            "Wait for the agent to finish, or stop it, before switching."
        !startAnew && (queue?.count ?: 0) > 0 ->
            "Send or remove the queued messages before switching."
        worktree == WorktreeState.MISSING ->
            "Whaleshark can’t find this session’s worktree. Check its folder or start a new session."
        worktree == WorktreeState.REMOVED -> "The worktree was removed."
        else -> null
    }

/**
 * The mode the session would run in after a switch to an agent offering [offers]: the highest that
 * is no higher than its own. [Switched.Refused] when the agent offers none of those, and
 * [Switched.Unknown] when the session's mode is not known, which leaves it to the server.
 */
internal fun EntityData.Session.switchMode(offers: List<OfferedMode>): Switched {
    val own = PermissionMode.entries.find { it.wire == mode } ?: return Switched.Unknown
    val mode = offers.map { it.mode }.filter { it <= own }.maxOrNull()
    return if (mode == null) Switched.Refused else Switched.To(mode)
}

internal sealed interface Switched {
    data object Unknown : Switched

    data object Refused : Switched

    data class To(val mode: PermissionMode) : Switched
}

private fun SessionResult.Failure.switchFailure(machine: String) =
    when {
        code == ErrorCodes.UNKNOWN_METHOD ->
            "The server on ${machine.oneLine()} is too old to switch agents."
        replyLost ->
            "The server did not reply. The agent may have switched. Check the session before trying again."
        else -> displayMessage()
    }
