package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the person does with the messages of a session that wait on this phone. */
internal class HeldState(private val owner: ComposerState) {
    private enum class Undo {
        AVAILABLE,
        SAVING,
        FAILED,
    }

    private class Removal(val message: UnsentMessage, val name: String) {
        var undo by mutableStateOf(Undo.AVAILABLE)
    }

    private val unsent
        get() = owner.machine.unsent

    private val outbox
        get() = owner.machine.drafts.outbox

    private val place = DraftKey(owner.machine.machineId, owner.id)
    private var pendingRemovals by mutableStateOf<Set<String>>(emptySet())
    private var removals by mutableStateOf<List<Removal>>(emptyList())

    private var failedRemoval by mutableStateOf<String?>(null)

    val failure: String?
        get() =
            when {
                removals.any { it.undo == Undo.FAILED } -> UNDO_FAILED
                failedRemoval != null &&
                    outbox[place].any { it.key == failedRemoval && it.state.waits } -> REMOVE_FAILED
                else -> null
            }

    val lastRemovedAt
        get() = removals.maxOfOrNull { it.message.at } ?: 0L

    fun removing(message: UnsentMessage) = message.key in pendingRemovals

    fun blocks(message: UnsentMessage) =
        removing(message) || removals.any { it.message.at < message.at }

    /** Whether the message that is being changed in the box is one of these. */
    val changes
        get() = outbox.has(place, owner.editing)

    val sendingQueued
        get() = outbox[place].any { it.state == UnsentState.TRIED && it.delivery == Delivery.QUEUE }

    /** The rows above the box, with each removed one in its place while it can return. */
    fun rows(
        queue: List<QueueEntry>,
        items: List<TimelineItem> = emptyList(),
    ): List<UnsentMessage> {
        val here =
            (outbox.arriving(place) + outbox[place]).filter { message ->
                message.returnToNew == null &&
                    (message.state.waits || message.delivery == Delivery.QUEUE) &&
                    queue.none(message::isIn) &&
                    (message.state != UnsentState.TRIED || items.none(message::isIn))
            }
        if (removals.isEmpty()) return here
        return (here + removals.map { it.message }).sortedBy { it.at }
    }

    /** What is on its way into the conversation, and not there yet. */
    fun onTheirWay(items: List<TimelineItem>) =
        (outbox.arriving(place) + outbox[place].filter { it.state == UnsentState.TRIED }).filter {
            message ->
            message.delivery != Delivery.QUEUE && items.none(message::isIn)
        }

    fun removalName(message: UnsentMessage) = removals.find { it.message.key == message.key }?.name

    fun removed(message: UnsentMessage) = removalName(message) != null

    fun edit(message: UnsentMessage) {
        owner.edit(message.key, message.content.draft())
        if (message.hidden) owner.failure = HIDDEN_IN_DRAFT
    }

    fun again(message: UnsentMessage) = unsent.again(owner.id, message.key)

    /** Removes [message], which [undo] can put back for [time] milliseconds. */
    fun remove(message: UnsentMessage, time: Long, name: String = message.text) {
        if (removing(message) || removed(message)) return
        pendingRemovals += message.key
        owner.machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val saved = unsent.remove(owner.id, message.key)
            pendingRemovals -= message.key
            if (!saved) {
                failedRemoval = message.key
                unsent.send(owner.id)
                return@launch
            }
            if (failedRemoval == message.key) failedRemoval = null
            val removal = Removal(message, name)
            removals += removal
            unsent.send(owner.id)
            delay(time)
            if (removal.undo == Undo.AVAILABLE) finish(removal)
        }
    }

    private fun finish(removal: Removal) {
        removals -= removal
        unsent.send(owner.id)
    }

    fun dismissAction(message: UnsentMessage): (() -> Unit)? {
        val removal = removals.find { it.message.key == message.key } ?: return null
        if (removal.undo != Undo.FAILED) return null
        return { if (removal.undo == Undo.FAILED && removal in removals) finish(removal) }
    }

    fun undo(message: UnsentMessage) {
        val removal = removals.find { it.message.key == message.key } ?: return
        if (removal.undo == Undo.SAVING) return
        removal.undo = Undo.SAVING
        owner.machine.scope.launch {
            if (unsent.putBack(owner.id, message)) finish(removal) else removal.undo = Undo.FAILED
        }
    }
}

private const val REMOVE_FAILED = "The message could not be removed. Free some space and try again."
private const val UNDO_FAILED =
    "The message could not be restored. Free some space and try Undo again."

/** The line above the box while the computer cannot be reached. */
@Composable
internal fun WaitingForConnection() {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.padding(horizontal = 12.dp, vertical = 4.dp)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
            .testTag("offline"),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        Icon(LineIcons.wifiOff, contentDescription = null, Modifier.size(18.dp), tint = muted)
        Text("Waiting for connection", color = muted, style = MaterialTheme.typography.bodyMedium)
    }
}

/** The messages that the server does not have yet, as rows of one surface on top of the box. */
@Composable
internal fun HeldMessages(
    controls: ComposerState,
    queue: List<QueueEntry>,
    room: Dp,
    paused: Boolean = false,
) {
    val held = controls.held
    val store =
        if (held.sendingQueued)
            controls.machine.timeline.collectAsState().value?.takeIf { it.session == controls.id }
        else null
    val rows = held.rows(queue, store?.snapshot?.collectAsState()?.value?.items.orEmpty())
    if (rows.isEmpty()) return
    val time = undoTime()
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        RoundedCornerShape(20.dp),
        LocalLookColors.current.group,
    ) {
        Column {
            if (rows.any { it.state == UnsentState.WAITING && !held.removed(it) })
                RowsWait("Not sent yet")
            LazyColumn(Modifier.heightIn(max = waitingHeight(room)).testTag("held")) {
                itemsIndexed(rows, { _, message -> message.key }) { index, message ->
                    val entry = remember(message) { message.asEntry() }
                    val motion = Modifier.animateItem()
                    val removed = held.removalName(message)
                    when {
                        removed != null ->
                            RemovedRow(motion, entry.id, removed, held.dismissAction(message)) {
                                held.undo(message)
                            }
                        paused -> RowText(entry, null, null, false, motion.fillMaxWidth())
                        message.key == controls.editing ->
                            EditedRow(motion, entry, !controls.sending && !controls.dictating) {
                                controls.stopEditing()
                            }
                        else ->
                            HeldRow(
                                motion,
                                controls,
                                message,
                                entry,
                                "unsent ${entry.actionName(index)}",
                                time,
                            )
                    }
                }
            }
        }
    }
}

@Composable
private fun HeldRow(
    modifier: Modifier,
    controls: ComposerState,
    message: UnsentMessage,
    entry: QueueEntry,
    name: String,
    time: Long,
) {
    val held = controls.held
    val mine = message.state.waits
    val removing = held.removing(message)
    val status =
        when (message.state) {
            UnsentState.WAITING ->
                controls.machine.drafts.outbox.progress[message.key]
                    ?: "Waiting for the computer".takeIf { message.localFiles }
            UnsentState.TAKEN -> null
            UnsentState.TRIED -> "Sending…"
            UnsentState.UNSURE -> "May not have arrived"
        }
    Row(
        modifier.fillMaxWidth().padding(end = if (mine) 4.dp else 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RowText(
            entry,
            null,
            status,
            false,
            Modifier.weight(1f)
                .then(
                    if (!mine) Modifier
                    else
                        Modifier.clickable(
                                controls.canEdit && !removing,
                                onClickLabel = "Change",
                                role = Role.Button,
                            ) {
                                held.edit(message)
                            }
                            .testTag("edit-${entry.id}")
                )
                .semantics(mergeDescendants = true) {},
        )
        if (!mine) return@Row
        if (message.state == UnsentState.UNSURE)
            TextButton(
                { held.again(message) },
                Modifier.heightIn(min = touchTarget).testTag("again-${entry.id}").semantics {
                    contentDescription = "Send again, $name"
                },
                enabled = !removing && !controls.folderRecovery.blocked,
            ) {
                Text("Send again")
            }
        IconAction(
            LineIcons.x,
            "Remove $name",
            "remove-${entry.id}",
            enabled = !removing,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
            held.remove(message, time, name)
        }
    }
}

/**
 * A message on its way, where it will stand in the conversation. A server that answers at once
 * shows the message itself, so it is only called [shown] after a moment.
 */
@Composable
internal fun SendingMessage(message: UnsentMessage, connected: Boolean, shown: () -> Unit) {
    var late by remember { mutableStateOf(message.age > SHOWN_AFTER) }
    LaunchedEffect(message.key) {
        if (!late) delay(SHOWN_AFTER)
        late = true
    }
    if (!late) return
    DisposableEffect(message.key) {
        shown()
        onDispose {}
    }
    Column(
        Modifier.fillMaxWidth().padding(top = 12.dp).testTag("sending-${message.key}"),
        Arrangement.spacedBy(4.dp),
        Alignment.End,
    ) {
        UserText(ItemContent.User(message.text, message.content.files.map { it.attachment }))
        if (message.state != UnsentState.TRIED) return@Column
        Text(
            if (connected) "Sending…" else "Not sent yet",
            Modifier.padding(end = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

/** Whether it stays on this phone until something changes, so that the person can change it. */
internal val UnsentState.waits
    get() = this == UnsentState.WAITING || this == UnsentState.UNSURE

internal const val SHOWN_AFTER = 150L

private val UnsentMessage.age
    get() = System.currentTimeMillis() - at
