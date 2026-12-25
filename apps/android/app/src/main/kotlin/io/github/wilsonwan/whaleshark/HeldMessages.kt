package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the person does with the messages of a session that wait on this phone. */
internal class HeldState(private val owner: ComposerState) {
    private class Removal(val message: UnsentMessage)

    private val unsent
        get() = owner.machine.unsent

    private val outbox
        get() = owner.machine.drafts.outbox

    private val place = DraftKey(owner.machine.machineId, owner.id)
    private var removals by mutableStateOf<List<Removal>>(emptyList())

    val lastRemovedAt
        get() = removals.maxOfOrNull { it.message.at } ?: 0L

    fun removedBefore(message: UnsentMessage) = removals.any { it.message.at < message.at }

    /** Whether the message that is being changed in the box is one of these. */
    val changes
        get() = outbox.has(place, owner.editing)

    /** The rows above the box, with each removed one in its place while it can return. */
    fun rows(queue: List<QueueEntry>): List<UnsentMessage> {
        val here =
            (outbox.arriving(place) + outbox[place]).filter { message ->
                (message.state.waits || message.delivery == Delivery.QUEUE) &&
                    queue.none(message::isIn)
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

    fun removed(message: UnsentMessage) = removals.any { it.message.key == message.key }

    fun edit(message: UnsentMessage) {
        owner.edit(message.key, message.content.draft())
        if (message.hidden) owner.failure = HIDDEN_IN_DRAFT
    }

    fun again(message: UnsentMessage) = unsent.again(owner.id, message.key)

    /** Removes [message], which [undo] can put back for [time] milliseconds. */
    fun remove(message: UnsentMessage, time: Long) {
        val removal = Removal(message)
        removals += removal
        unsent.remove(owner.id, message.key)
        owner.machine.scope.launch {
            delay(time)
            if (removal in removals) {
                removals -= removal
                unsent.send(owner.id)
            }
        }
    }

    fun undo(message: UnsentMessage) {
        val removal = removals.find { it.message.key == message.key } ?: return
        removals -= removal
        unsent.putBack(owner.id, message)
    }
}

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
internal fun HeldMessages(controls: ComposerState, queue: List<QueueEntry>, room: Dp) {
    val held = controls.held
    val rows = held.rows(queue)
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
                items(rows, { it.key }) { message ->
                    val entry = remember(message) { message.asEntry() }
                    val motion = Modifier.animateItem()
                    when {
                        held.removed(message) -> RemovedRow(motion, entry.id) { held.undo(message) }
                        message.key == controls.editing ->
                            EditedRow(motion, entry, !controls.sending && !controls.dictating) {
                                controls.stopEditing()
                            }
                        else -> HeldRow(motion, controls, message, entry, time)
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
    time: Long,
) {
    val held = controls.held
    val mine = message.state.waits
    val status =
        when (message.state) {
            UnsentState.WAITING,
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
                                controls.canEdit,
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
                Modifier.heightIn(min = touchTarget).testTag("again-${entry.id}"),
            ) {
                Text("Send again")
            }
        IconAction(
            LineIcons.x,
            "Remove",
            "remove-${entry.id}",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
            held.remove(message, time)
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
