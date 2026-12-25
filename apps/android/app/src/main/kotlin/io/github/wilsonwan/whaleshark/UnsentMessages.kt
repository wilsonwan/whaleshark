package io.github.wilsonwan.whaleshark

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

    private fun place(session: String) = DraftKey(machine.machineId, session)

    /** The keys of what could not go out as soon as it was written. */
    private val waited = mutableSetOf<String>()

    /** Sends as soon as the computer can be reached, also while the app is not on screen. */
    fun follow() {
        machine.scope.launch {
            combine(
                    machine.link.state,
                    machine.link.directory.snapshot,
                    machine.link.directory.activity,
                    machine.selected,
                ) { _, _, _, _ ->
                }
                .collect { sendAll() }
        }
    }

    private fun sendAll() {
        if (reachable() == null) return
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
    ) {
        val place = place(session)
        if (reachable() == null || outbox[place].isNotEmpty()) waited += key
        val at = maxOf(System.currentTimeMillis(), (outbox[place].lastOrNull()?.at ?: 0) + 1)
        val archived = row.archivedAt != null
        change(place) {
            it +
                UnsentMessage(
                    key,
                    at,
                    content,
                    delivery,
                    state,
                    row.project,
                    archived,
                    replaces = replaces,
                )
        }
    }

    /**
     * Puts a changed message in the place of the old one. It is another message to the server.
     * Returns false when the old one no longer waits.
     */
    fun replace(session: String, message: String, content: SavedText): Boolean {
        if (outbox[place(session)].none { it.key == message && it.state.waits }) return false
        change(place(session)) { all ->
            all.map {
                if (it.key != message) it
                else
                    it.copy(
                        key = UUID.randomUUID().toString(),
                        content = content,
                        state = UnsentState.WAITING,
                        hidden = false,
                    )
            }
        }
        return true
    }

    /** Sends a message again that did not show up on the server. */
    fun again(session: String, message: String) =
        change(place(session)) { all ->
            all.map { if (it.key == message) it.copy(state = UnsentState.WAITING) else it }
        }

    fun remove(session: String, message: String) =
        change(place(session)) { all -> all.filter { it.key != message } }

    fun putBack(session: String, message: UnsentMessage, after: List<String>) =
        change(place(session)) { all ->
            val at = all.indexOfFirst { it.key in after }.takeIf { it >= 0 } ?: all.size
            all.take(at) + message + all.drop(at)
        }

    private fun change(place: DraftKey, change: (List<UnsentMessage>) -> List<UnsentMessage>) {
        outbox.change(place, change)
        machine.scope.launch { outbox.save() }
        send(place)
    }

    /** Sends what waits for [session] now, such as after a change to it ended. */
    fun send(session: String) = send(place(session))

    private fun send(place: DraftKey) {
        if (reachable() == null || !sending.add(place)) return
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
        val connection = reachable() ?: return false
        val message = outbox[place].find { it.state != UnsentState.UNSURE } ?: return false
        if (machine.drafts.edits(place) == message.key) {
            if (machine.selected.value == place.session) return false
            endUnchanged(place, message)
        }
        val directory = machine.link.directory.snapshot.value
        val row = directory.session(checkNotNull(place.session))?.data as? EntityData.Session
        val tried = message.state == UnsentState.TRIED
        val keys = MESSAGE_KEYS in connection.features
        if (tried && (message.hidden || row == null || !keys))
            return lookFor(place, message, connection, listed = row != null)
        if (message.hidden) return giveBack(place, message, HIDDEN_IN_DRAFT)
        if (row != null && (row.archivedAt == null || message.archived))
            return hand(place, message, connection, row)
        val project = message.project?.let { EntityKey("project", it) }
        if (project == null || project in directory.entities)
            return giveBack(place, message, ARCHIVED)
        return giveBack(place, message, REMOVED, DraftKey(place.machine, null))
    }

    /** Empties the box of a message that was opened to change it, and left as it was. */
    private fun endUnchanged(place: DraftKey, message: UnsentMessage) {
        val drafts = machine.drafts
        if (drafts.protected(place) || drafts[place].saved() != message.content) return
        drafts[place] = Draft()
        drafts.endEdit(place)
    }

    private fun mark(place: DraftKey, message: UnsentMessage, state: UnsentState) =
        outbox.change(place) { all ->
            all.map { if (it.key == message.key) it.copy(state = state) else it }
        }

    private suspend fun hand(
        place: DraftKey,
        message: UnsentMessage,
        connection: Connected,
        row: EntityData.Session,
    ): Boolean {
        val waited = message.key in waited || System.currentTimeMillis() - message.at > LATE
        val late = waited && message.replaces == null
        val delivery = if (late) message.delivery.now(row) else message.delivery
        if (late && row.running && row.queue == null) return false
        mark(place, message, UnsentState.TRIED)
        outbox.save()
        if (message.replaces != null) machine.goingBack(checkNotNull(place.session)).stopWaiting()
        var sent = message.copy(delivery = delivery)
        suspend fun write(chosen: Delivery?): SessionResult<Unit>? {
            sent = message.copy(delivery = chosen)
            return machine.actions.write(connection) {
                send(
                    checkNotNull(place.session),
                    message.text,
                    chosen,
                    message.content.files.map { it.attachment },
                    again = message.content.files.any { it.again },
                    key = message.key.takeIf { MESSAGE_KEYS in connection.features },
                    replaces = message.replaces,
                )
            }
        }
        var result = write(delivery)
        val others = if (late && row.queue != null) message.delivery.whileRunning() else emptyList()
        for (other in others - setOfNotNull(delivery)) if (result.waits()) result = write(other)
        val same = machine.connection === connection
        when {
            result is Success -> {
                machine.used(connection, row.agent, row.choice)
                took(place, sent)
            }
            result is Failure && result.replyLost -> if (same) delay(PAUSE)
            result is Failure && (result.code != null || same) ->
                refused(place, sent, connection, result)
            else -> {
                mark(place, message, message.state)
                outbox.save()
                if (same) delay(PAUSE)
            }
        }
        return true
    }

    private suspend fun took(place: DraftKey, message: UnsentMessage) {
        waited -= message.key
        outbox.change(place) { all -> all.filter { it.key != message.key } }
        if (message.delivery != Delivery.STEER) {
            val taken = message.copy(state = UnsentState.TAKEN)
            outbox.arrives(place, taken)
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
        val draft = message.content.draft()
        failure.markLost(draft)
        giveBack(place, message, failure.sendFailure(draft), draft = draft)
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
        machine.drafts.giveBack(
            box,
            draft,
            why,
            replaces = message.replaces.takeIf { box == place },
        )
        outbox.change(place) { all -> all.filter { it.key != message.key } }
        outbox.save()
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
            message.hidden -> giveBack(place, message, HIDDEN_IN_DRAFT)
            else -> {
                mark(place, message, if (listed) UnsentState.UNSURE else UnsentState.WAITING)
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
        if ((queue as Success).value.any { message.isAs(it.id, it.text, it.at) }) return true
        val page = machine.actions.timelinePage(connection, session, before = null)
        return (page as? Success)?.value?.items?.any { message.isIn(it) }
    }
}

internal fun UnsentMessage.isIn(item: TimelineItem) =
    (item.content as? ItemContent.User)?.let { isAs(item.id, it.text, item.time) } == true

private fun Delivery?.now(row: EntityData.Session) =
    when {
        row.running -> whileRunning().first()
        this == Delivery.STEER -> Delivery.START
        else -> this
    }

private fun Delivery?.whileRunning() =
    if (this == Delivery.STEER) listOf(Delivery.STEER, Delivery.QUEUE) else listOf(Delivery.QUEUE)

private fun SessionResult<Unit>?.waits() =
    this is Failure && (code == ErrorCodes.SESSION_BUSY || code == ErrorCodes.UNSUPPORTED)

private const val ARCHIVED = "This session was archived, so the message was not sent."
private const val REMOVED = "The session of this message is gone, so the message was not sent."

/** How long after the press the session may have moved on. */
private const val LATE = 2000L
private const val PAUSE = 2000L

/** How long the message stays in view for its item to arrive after the server took it. */
private const val ARRIVAL = 3000L
