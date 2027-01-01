package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.util.UUID
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/** Sends what waits for the sessions of one computer, one after the other in each. */
internal class UnsentMessages(private val machine: MachineSessions) {
    private val outbox
        get() = machine.drafts.outbox

    private val sending = mutableSetOf<DraftKey>()
    private val afterSend = mutableMapOf<String, () -> Unit>()

    private fun place(session: String) = DraftKey(machine.machineId, session)

    /** The keys of what could not go out as soon as it was written. */
    private val waited = mutableSetOf<String>()

    /** The keys of what did more than stand behind a message that was on its way. */
    private val held = mutableSetOf<String>()

    private fun hold(place: DraftKey): Boolean {
        held += outbox[place].map { it.key }
        return false
    }

    private fun onItsWay(place: DraftKey, message: UnsentMessage) =
        message.state != UnsentState.UNSURE &&
            message.returnToNew == null &&
            machine.drafts.edits(place) != message.key &&
            message.key !in held

    /** Sends as soon as the computer can be reached, also while the app is not on screen. */
    fun follow() {
        machine.scope.launch {
            var checked: Connected? = null
            var reported: Pair<Connected, List<String>>? = null
            combine(
                    machine.link.state,
                    machine.link.directory.snapshot,
                    machine.link.directory.activity,
                    machine.selected,
                    snapshotFlow {
                        Triple(
                            machine.agents.current(machine.connection),
                            outbox.places(machine.machineId),
                            machine.drafts.waitingSessions(machine.machineId),
                        )
                    },
                ) { _, _, _, _, _ ->
                }
                .collect {
                    val connection = machine.connection
                    if (connection !== checked) {
                        checked = connection
                        if (connection != null && SIDE_CHAT_KEYS in connection.features) {
                            for (key in machine.drafts.sideQuestions(machine.machineId)) {
                                val address = key.session!!.removePrefix(SIDE_CHAT_PREFIX)
                                val session = address.substringBefore('\n')
                                val chat = address.substringAfter('\n', "")
                                if (chat.isEmpty()) machine.sideChat(session).recover(connection)
                                else machine.chatBook(session).state(chat).recover(connection)
                            }
                        }
                    }
                    if (connection != null && ARCHIVE_AFTER_MERGE in connection.features) {
                        val sessions = machine.drafts.waitingSessions(machine.machineId)
                        val current = connection to sessions
                        if (current != reported) {
                            val result =
                                machine.actions.write(connection) {
                                    send(unsentSessions(machine.machineId, sessions))
                                }
                            if (result is Success) reported = current
                        }
                    } else reported = null
                    sendAll()
                }
        }
    }

    /** Goes on with the messages that waited for the list of agents. */
    fun agentsRead() = sendAll()

    private fun sendAll() {
        if (reachable() == null) afterSend.clear()
        for (key in outbox.places(machine.machineId)) send(key)
    }

    private fun reachable() =
        machine.connection?.takeIf {
            machine.link.directory.activity.value.current
        }

    /** Whether a message for [session] is on its way. */
    fun sends(session: String) = outbox[place(session)].any { it.state != UnsentState.UNSURE }

    fun add(
        session: String,
        content: SavedText,
        delivery: Delivery?,
        row: EntityData.Session,
        key: String = UUID.randomUUID().toString(),
        state: UnsentState = UnsentState.WAITING,
        replaces: String? = null,
        sentWithKey: Boolean = false,
        accepted: (() -> Unit)? = null,
        queued: () -> Unit = {},
    ) {
        val place = place(session)
        val connection = reachable()
        val offline = connection == null
        val lastRemovedAt = machine.heldFor(session)?.lastRemovedAt ?: 0L
        val last = maxOf(lastRemovedAt, outbox[place].lastOrNull()?.at ?: 0)
        val at = maxOf(System.currentTimeMillis(), last + 1)
        val archived = row.archivedAt != null
        val message =
            UnsentMessage(
                key,
                at,
                content,
                delivery,
                state,
                row.project,
                archived,
                agent = row.agent,
                replaces = replaces,
                replaceThrough =
                    replaces?.let {
                        machine.timeline.value
                            ?.takeIf { it.session == session }
                            ?.snapshot
                            ?.value
                            ?.items
                            ?.lastOrNull()
                            ?.seq ?: 0L
                    },
                sentWithKey = sentWithKey,
            )
        if ((!offline && !message.localFiles) || state != UnsentState.WAITING) {
            if (offline || lastRemovedAt > 0 || outbox[place].isNotEmpty()) waited += key
            val tried = state != UnsentState.WAITING
            if (tried || lastRemovedAt > 0 || !outbox[place].all { onItsWay(place, it) })
                held += key
            queued()
            if (connection != null && accepted != null)
                afterSend[key] = { if (machine.connection === connection) accepted() }
            change(place) { it + message }
            return
        }
        if (connection != null && accepted != null)
            afterSend[key] = { if (machine.connection === connection) accepted() }
        store(place, { it + message }) {
            if (offline || lastRemovedAt > 0 || outbox[place].size > 1) {
                waited += key
                held += key
            }
            queued()
        }
    }

    private fun store(
        place: DraftKey,
        change: (List<UnsentMessage>) -> List<UnsentMessage>,
        queued: () -> Unit,
    ) {
        machine.drafts.beginSend(place)
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                if (outbox.store(place, change)) queued()
                else machine.drafts.warnings[place] = SAVE_FAILED_MESSAGE
            } finally {
                machine.drafts.finishSend(place)
            }
            send(place)
        }
    }

    fun replace(session: String, message: String, content: SavedText, queued: () -> Unit): Boolean {
        val place = place(session)
        val old = outbox[place].find { it.key == message && it.state.waits } ?: return false
        val next =
            old.copy(
                key = UUID.randomUUID().toString(),
                content = content,
                state = UnsentState.WAITING,
                hidden = false,
                before = null,
                sentWithKey = false,
            )
        fun replaceOld(all: List<UnsentMessage>) = all.map { if (it == old) next else it }
        store(place, ::replaceOld) {
            afterSend.remove(message)
            queued()
        }
        return true
    }

    /** Sends a message again that did not show up on the server. */
    fun again(session: String, message: String) =
        change(place(session)) { all ->
            all.map {
                if (it.key == message) it.copy(state = UnsentState.WAITING, before = null) else it
            }
        }

    suspend fun remove(session: String, message: String): Boolean {
        val saved = outbox.store(place(session)) { all -> all.filter { it.key != message } }
        if (saved) afterSend.remove(message)
        return saved
    }

    suspend fun putBack(session: String, message: UnsentMessage) =
        outbox.store(place(session)) { all -> (all + message).sortedBy { it.at } }

    private fun change(place: DraftKey, change: (List<UnsentMessage>) -> List<UnsentMessage>) {
        outbox.change(place, change)
        machine.scope.launch { outbox.save() }
        send(place)
    }

    /** Sends what waits for [session] now, such as after a change to it ended. */
    fun send(session: String) = send(place(session))

    private fun send(place: DraftKey) {
        if (!sending.add(place)) return
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                do {
                    val more = sendNext(place)
                } while (more)
            } finally {
                sending -= place
            }
        }
    }

    /** Whether there may be more to send now. */
    private suspend fun sendNext(place: DraftKey): Boolean {
        val message =
            outbox[place].find { it.state != UnsentState.UNSURE || it.returnToNew != null }
                ?: return hold(place)
        val newSession = DraftKey(place.machine, null)
        val drafts = machine.drafts
        if (drafts.returned(place, message.key)) return finishReturn(place, message, place)
        if (drafts.returned(newSession, message.key))
            return finishReturn(place, message, newSession)
        message.returnToNew?.let { new ->
            val box = if (new) newSession else place
            return giveBack(place, message, if (new) REMOVED else "The message was not sent.", box)
        }
        val connection = reachable() ?: return hold(place)
        val session = checkNotNull(place.session)
        if (machine.recoveryFor(session)?.blocked == true) return hold(place)
        if (machine.heldFor(session)?.blocks(message) == true) return hold(place)
        if (machine.drafts.edits(place) == message.key) {
            if (machine.drafts.sending(place) || machine.selected.value == place.session)
                return hold(place)
            endUnchanged(place, message)
        }
        val directory = machine.link.directory.snapshot.value
        val row = directory.session(session)?.data as? EntityData.Session
        if (row?.move.blocksWriting) return false
        if (directory.pausedProjectOf(session) != null) return hold(place)
        val tried = message.state == UnsentState.TRIED
        val switched = message.agent != null && message.agent != row?.agent
        val keys = MESSAGE_KEYS in connection.features
        if (tried && (switched || message.hidden || row == null || !keys || !message.sentWithKey))
            return lookFor(place, message, connection, listed = row != null)
        if (row == null) {
            val folder = message.project?.let { EntityKey("project", it) }
            if (folder != null && folder !in directory.entities)
                return giveBack(place, message, REMOVED, newSession)
            val result = machine.actions.get(connection, listOf(session))
            val now = machine.link.directory.snapshot.value
            if (
                reachable() !== connection ||
                    now.reset != directory.reset ||
                    now.session(session) != null ||
                    message !in outbox[place]
            )
                return true
            val reply = (result as? Success)?.value
            when {
                result is Failure && result.code == ErrorCodes.UNKNOWN_METHOD -> Unit
                reply == null || reply.epoch != now.cursor?.epoch -> {
                    delay(PAUSE)
                    return true
                }
                reply.sessions.isEmpty() && reply.missing == listOf(session) ->
                    return giveBack(place, message, REMOVED, newSession)
                reply.sessions.singleOrNull()?.id != session || reply.missing.isNotEmpty() -> {
                    delay(PAUSE)
                    return true
                }
            }
        }
        if (message.hidden) return giveBack(place, message, HIDDEN_IN_DRAFT)
        if (row == null || row.archivedAt != null && !message.archived)
            return giveBack(place, message, ARCHIVED)
        if (switched)
            return giveBack(place, message, "The agent changed. Check the message before sending.")
        if (message.localFiles && !tried) {
            if (message.project != null && message.project != row.project)
                return giveBack(
                    place,
                    message,
                    "The project changed. Check the message before sending.",
                )
            val files = message.content.files
            val limits = attachmentLimits(connection.features)
            val agents = machine.agents.current(connection)
            if (agents == null) {
                machine.agents.refresh(connection)
                return hold(place)
            }
            if (agents is Failure) return giveBack(place, message, agents.message)
            val agent = machine.agents.agent(connection, row.agent)
            val checked = mutableListOf<UploadChip>()
            for (file in files) {
                val chip = UploadChip(file)
                val reason = chip.rejection(checked, agent, limits)
                if (reason != null) return giveBack(place, message, "${chip.name} · $reason")
                checked.add(chip)
            }
            val index = files.indexOfFirst {
                it.local != null &&
                    (it.onPhone || System.currentTimeMillis() - it.since >= KEPT_BY_SERVER_MS)
            }
            if (index >= 0) return upload(place, message, connection, index)
        }
        return hand(place, message, connection, row)
    }

    private suspend fun upload(
        place: DraftKey,
        message: UnsentMessage,
        connection: Connected,
        index: Int,
    ): Boolean {
        val saved = message.content.files[index]
        val file =
            machine.drafts.copies?.source(saved)
                ?: return giveBack(
                    place,
                    message,
                    "${saved.attachment.name} is missing from this phone.",
                )
        machine.uploads++
        val result =
            try {
                machine.actions.upload(connection, file.name, file.size, { file.open() }) {
                    outbox.progress[message.key] =
                        "${file.name} · Uploading ${fileSize(it)} of ${fileSize(file.size)}"
                }
            } finally {
                outbox.progress.remove(message.key)
                machine.uploads--
            }
        if (message !in outbox[place] || machine.drafts.edits(place) == message.key) return true
        if (result is Failure) {
            if (reachable() !== connection || result.replyLost) {
                hold(place)
                if (reachable() === connection) delay(PAUSE)
                return true
            }
            val draft = message.content.draft()
            draft.chips[index].failed(result.message)
            return giveBack(place, message, "${file.name} · ${result.message}", draft = draft)
        }
        val attachment = (result as Success).value
        val ready = saved.copy(attachment = attachment, since = System.currentTimeMillis())
        return rememberFile(place, message, message.withFile(index, ready))
    }

    private suspend fun rememberFile(
        place: DraftKey,
        previous: UnsentMessage,
        next: UnsentMessage,
    ): Boolean {
        fun replaceCurrent(all: List<UnsentMessage>) = all.map {
            if (it.key == previous.key && it.content == previous.content) next else it
        }
        if (outbox.store(place, ::replaceCurrent)) return true
        machine.drafts.warnings[place] = SAVE_FAILED_MESSAGE
        hold(place)
        return false
    }

    /** Empties the box of a message that was opened to change it, and left as it was. */
    private fun endUnchanged(place: DraftKey, message: UnsentMessage) {
        val drafts = machine.drafts
        if (drafts.protected(place) || drafts[place].saved() != message.content) return
        drafts[place] = Draft()
        drafts.endEdit(place)
    }

    private fun update(place: DraftKey, message: UnsentMessage) =
        outbox.change(place) { all -> all.map { if (it.key == message.key) message else it } }

    private fun matchesBeforeSend(
        session: String,
        connection: Connected,
        row: EntityData.Session,
        text: String,
    ): Set<String>? {
        if (MESSAGE_KEYS in connection.features) return null
        val store = machine.timeline.value?.takeIf { it.session == session } ?: return null
        val view = store.snapshot.value.takeIf { it.current && !it.detached } ?: return null
        val queue =
            if ((row.queue?.count ?: 0) == 0L) emptyList()
            else {
                val owner = machine.composer?.takeIf { it.id == session } ?: return null
                (machine.queue.current(owner, connection) as? Success)?.value ?: return null
            }
        return buildSet {
            for (item in view.items) if ((item.content as? ItemContent.User)?.text == text)
                add(item.id)
            for (entry in queue) if (entry.text == text) add(entry.id)
        }
    }

    private suspend fun hand(
        place: DraftKey,
        message: UnsentMessage,
        connection: Connected,
        row: EntityData.Session,
    ): Boolean {
        val old = System.currentTimeMillis() - message.at > LATE
        val waits = old || message.key in waited || message.key in held && row.queue != null
        val late = waits && message.replaces == null
        val starts =
            !old &&
                message.key !in held &&
                message.delivery == null &&
                message.replaces == null &&
                row.queue != null
        val ways =
            when {
                starts -> followUp(connection, row)
                late -> message.delivery.whileRunning()
                else -> emptyList()
            }
        val delivery =
            when {
                row.running && ways.isNotEmpty() -> ways.first()
                late && message.delivery == Delivery.STEER -> Delivery.START
                else -> message.delivery
            }
        if (late && row.running && row.queue == null) return false
        val accepted = afterSend.remove(message.key)
        val before = matchesBeforeSend(checkNotNull(place.session), connection, row, message.text)
        val keyed = MESSAGE_KEYS in connection.features
        val tried = message.copy(state = UnsentState.TRIED, before = before, sentWithKey = keyed)
        update(place, tried)
        val warnings = machine.drafts.warnings
        if (place !in outbox.save()) {
            if (warnings[place] == SAVE_FAILED_MESSAGE) warnings.remove(place)
        } else if (
            !keyed || message.state == UnsentState.WAITING && !machine.drafts.saveCurrent(place)
        ) {
            update(place, message)
            warnings[place] = SAVE_FAILED_MESSAGE
            if (!keyed) return false
            delay(PAUSE)
            return true
        }
        suspend fun retry() {
            update(place, message)
            hold(place)
            outbox.save()
            if (machine.connection === connection) delay(PAUSE)
        }
        val through = message.replaces?.let { message.replaceThrough ?: 0L }
        val guarded = GUARDED_EDITS in connection.features
        if (through != null && !guarded) {
            var beforeSeq: Long? = null
            while (true) {
                val page =
                    machine.actions.timelinePage(connection, checkNotNull(place.session), beforeSeq)
                if (page is Failure) {
                    retry()
                    return true
                }
                val history = (page as Success).value
                val items = history.items
                if (keyed && items.any { it.id == message.key && it.content is ItemContent.User }) {
                    took(place, tried)
                    return true
                }
                if (items.any { it.seq > through && it.content.beginsTurn })
                    return giveBack(
                        place,
                        message,
                        "There are newer messages. Send again to remove them and replace the earlier message.",
                    )
                beforeSeq = items.firstOrNull()?.seq ?: break
                if (!history.older || beforeSeq <= through) break
            }
        }
        var sent = tried.copy(delivery = delivery)
        suspend fun write(chosen: Delivery?): SessionResult<Unit>? {
            sent = tried.copy(delivery = chosen)
            return machine.actions.write(connection) {
                send(
                    checkNotNull(place.session),
                    message.text,
                    chosen,
                    message.content.files.map { it.attachment },
                    again = message.content.files.any { it.again },
                    key = message.key.takeIf { MESSAGE_KEYS in connection.features },
                    replaces = message.replaces,
                    replaceThrough = through.takeIf { guarded },
                    quotes = message.content.excerpts.quoteLinks(message.content.command),
                )
            }
        }
        var result = write(delivery)
        val others = if (row.queue == null) emptyList() else ways - setOfNotNull(delivery)
        if (!starts || delivery != null || result.busy())
            for (other in others) if (result.waits()) result = write(other)
        val same = machine.connection === connection
        when {
            result is Success -> {
                machine.used(connection, row.agent, row.choice)
                took(place, sent)
                accepted?.invoke()
            }
            result is Failure && result.replyLost -> {
                hold(place)
                if (same) delay(PAUSE)
            }
            result is Failure && (result.code != null || same) ->
                refused(place, sent, connection, result)
            else -> retry()
        }
        return true
    }

    private fun followUp(connection: Connected, row: EntityData.Session): List<Delivery> {
        val steers = machine.agents.agent(connection, row.agent)?.steer != false
        val action = if (steers) SendAction.STEER else SendAction.QUEUE
        val way = action.preferred(connection, machine.waitForEnd()).delivery
        return listOfNotNull(way, Delivery.QUEUE).distinct()
    }

    fun retireArrivals(session: String) {
        val place = place(session)
        val arriving = outbox.arriving(place)
        if (arriving.isEmpty()) return
        val owner = machine.composer?.takeIf { it.id == session }
        val connection = machine.connection
        val queue =
            if (owner != null && connection != null) machine.queue.entries(owner, connection)
            else null
        val items = machine.timeline.value?.takeIf { it.session == session }?.snapshot?.value?.items
        for (message in arriving) if (
            queue.orEmpty().any(message::isIn) || items.orEmpty().any(message::isIn)
        )
            outbox.arrived(place, message)
    }

    private suspend fun took(place: DraftKey, message: UnsentMessage) {
        waited -= message.key
        held -= message.key
        if (message.replaces != null) machine.goingBack(checkNotNull(place.session)).stopWaiting()
        outbox.change(place) { all -> all.filter { it.key != message.key } }
        if (message.delivery != Delivery.STEER) {
            val taken = message.copy(state = UnsentState.TAKEN)
            outbox.arrives(place, taken)
            retireArrivals(checkNotNull(place.session))
            machine.scope.launch {
                delay(ARRIVAL)
                outbox.arrived(place, taken)
            }
        }
        outbox.save()
    }

    private suspend fun refused(
        place: DraftKey,
        message: UnsentMessage,
        connection: Connected,
        failure: Failure,
    ) {
        if (failure.code == ErrorCodes.NOT_FOUND) {
            val index =
                message.content.files.indexOfFirst {
                    it.local != null &&
                        !it.onPhone &&
                        "No attachment has the id \"${it.attachment.id}\"" in failure.message
                }
            if (index >= 0) {
                val pending = message.content.files[index].pending()
                val next = message.withFile(index, pending).copy(state = UnsentState.WAITING)
                if (!rememberFile(place, message, next)) delay(PAUSE)
                return
            }
        }
        val draft = message.content.draft()
        failure.markLost(draft)
        giveBack(place, message, failure.sendFailure(draft), draft = draft)
        if (SESSION_FOLDER_RECOVERY in connection.features) {
            val epoch = machine.link.directory.snapshot.value.cursor?.epoch
            machine
                .composerFor(checkNotNull(place.session), epoch)
                .folderRecovery
                .rejected(connection, message.content)
        }
        val steer = message.delivery == Delivery.STEER && failure.code == ErrorCodes.UNSUPPORTED
        if (steer || failure.code == ErrorCodes.MODE_UNAVAILABLE) machine.agents.refresh(connection)
    }

    /** Puts the words into the box of [box], which says [why]. */
    private suspend fun giveBack(
        place: DraftKey,
        message: UnsentMessage,
        why: String,
        box: DraftKey = place,
        draft: Draft = message.content.draft(),
    ): Boolean {
        afterSend.remove(message.key)
        machine.drafts.giveBack(
            box,
            draft,
            why,
            replaces = message.replaces.takeIf { box == place },
        )
        return finishReturn(place, message, box)
    }

    private suspend fun finishReturn(
        place: DraftKey,
        message: UnsentMessage,
        box: DraftKey,
    ): Boolean {
        while (!machine.drafts.saveCurrent(box, returned = message.key)) {
            update(place, message.copy(state = UnsentState.UNSURE, returnToNew = box != place))
            outbox.save()
            delay(PAUSE)
            if (!outbox.has(place, message.key)) return true
        }
        outbox.change(place) { all -> all.filter { it.key != message.key } }
        while (place in outbox.save()) delay(PAUSE)
        return true
    }

    /** Looks for a message on a server that would add it a second time. */
    private suspend fun lookFor(
        place: DraftKey,
        message: UnsentMessage,
        connection: Connected,
        listed: Boolean,
    ): Boolean {
        val found = arrived(checkNotNull(place.session), message, connection)
        when {
            found == null -> delay(PAUSE)
            found -> took(place, message)
            listed && message.hidden -> giveBack(place, message, HIDDEN_IN_DRAFT)
            else -> {
                val state = if (listed) UnsentState.UNSURE else UnsentState.WAITING
                update(place, message.copy(state = state, before = null))
                outbox.save()
            }
        }
        return true
    }

    /** Null when the server did not say. */
    private suspend fun arrived(
        session: String,
        message: UnsentMessage,
        connection: Connected,
    ): Boolean? {
        val queue = machine.actions.queue(connection, session)
        if (queue is Failure) return false.takeIf { queue.code == ErrorCodes.NOT_FOUND }
        val entries = (queue as Success).value
        if (entries.any { it.id == message.key }) return true
        val page = machine.actions.timelinePage(connection, session, before = null)
        val items = (page as? Success)?.value?.items ?: return null
        if (items.any { it.id == message.key && it.content is ItemContent.User }) return true
        if (message.before == null || message.sentWithKey) return false
        return entries.count(message::isIn) + items.count(message::isIn) == 1
    }
}

internal fun UnsentMessage.isIn(item: TimelineItem) =
    (item.content as? ItemContent.User)?.let {
        it.from == null && isAs(item.id, it.text, item.time, it.attachments)
    } == true

private fun Delivery?.whileRunning() =
    if (this == Delivery.STEER) listOf(Delivery.STEER, Delivery.QUEUE) else listOf(Delivery.QUEUE)

private fun SessionResult<Unit>?.busy() = this is Failure && code == ErrorCodes.SESSION_BUSY

private fun SessionResult<Unit>?.waits() =
    busy() || this is Failure && code == ErrorCodes.UNSUPPORTED

private const val SAVE_FAILED_MESSAGE =
    "The phone could not save this message. Free up space and try again."
private const val ARCHIVED = "This session was archived, so the message was not sent."
private const val REMOVED = "The session of this message is gone, so the message was not sent."

/** How long after the press the session may have moved on. */
private const val LATE = 2000L
private const val PAUSE = 2000L

/** How long the message stays in view for its item to arrive after the server took it. */
private const val ARRIVAL = 3000L
