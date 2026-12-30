package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

private const val UNDO_MS = 6000L
private const val ROW_TEXT = 300
private const val LIST_SHARE = 0.3f
private val listHeight = 196.dp
private val listShape = RoundedCornerShape(20.dp)

internal fun waitingHeight(room: Dp) = minOf(listHeight, room * LIST_SHARE)

/** How long something can be taken back, in milliseconds. It is longer where the person asks so. */
@Composable
internal fun undoTime(usual: Long = UNDO_MS) =
    LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
        usual,
        containsText = true,
        containsControls = true,
    ) ?: usual

/** What all the rows below it wait for. */
@Composable
internal fun RowsWait(text: String) {
    Text(
        text,
        Modifier.padding(start = 16.dp, top = 10.dp, end = 16.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )
}

/** The messages that wait for the agent, as rows of one surface on top of the box. */
@Composable
internal fun WaitingMessages(
    controls: ComposerState,
    session: EntityData.Session,
    connection: Connected?,
    agent: Agent?,
    room: Dp,
    paused: Boolean = false,
) {
    val waiting = controls.waiting
    if (connection == null) {
        if (waiting.removals.isNotEmpty())
            LazyColumn(Modifier.heightIn(max = waitingHeight(room))) {
                items(waiting.removals, { it.entry.id }) { removal ->
                    RemovedRow(Modifier, removal.entry.id, removal.name) {
                        waiting.undo(removal)
                    }
                }
            }
        return
    }
    if (session.queue == null) return
    val queue = controls.machine.queue
    val read = queue.current(controls, connection)
    if (read is SessionResult.Failure) {
        Box(Modifier.padding(horizontal = 16.dp)) {
            FailureLine(read.displayMessage(), "retry-queue") {
                queue.refresh(controls, connection)
            }
        }
        return
    }
    val list = rememberLazyListState()
    val drag = rememberRowDrag(list)
    val queued = waiting.rows(connection)
    if (queued.isEmpty()) return
    val store =
        controls.machine.timeline.collectAsState().value?.takeIf { it.session == controls.id }
    val items = store?.snapshot?.collectAsState()?.value?.items.orEmpty()
    val rows =
        queued
            .filterNot { entry ->
                waiting.removal(entry.id) == null &&
                    items.any { it.id == entry.id && it.content is ItemContent.User }
            }
            .inOrder(drag.order)
    if (rows.isEmpty()) return
    val replies =
        if (session.running && store != null && QUICK_REPLIES in connection.features)
            key(store) { store.quickReplies.collectAsState() }
        else null
    val ids = rows.map { it.id }
    val look = LocalLookColors.current
    if (controls.editConflict) {
        val index = rows.indexOfFirst { it.id == controls.editing }
        LaunchedEffect(index, rows.getOrNull(index)?.revision) {
            if (index >= 0) list.scrollToItem(index)
        }
    } else ShowNewest(ids) { list.animateScrollToItem(ids.lastIndex) }
    val acts = QUEUE_ACTIONS in connection.features
    val here = rows.filter { waiting.removal(it.id) == null }
    val time = undoTime()
    fun place(entry: QueueEntry, order: List<String>) {
        val next = order.drop(order.indexOf(entry.id) + 1).find { waiting.removal(it) == null }
        waiting.move(connection, entry, next)
    }
    fun act(entry: QueueEntry, action: QueueAction) =
        controls.unqueue(connection, session.agent, entry, action)
    fun actions(entry: QueueEntry): WaitingActs {
        val free = !controls.busy(Operation.UNQUEUE) && !waiting.sends(entry)
        val at = here.indexOf(entry)
        val others = here.map { it.id } - entry.id
        fun step(by: Int) {
            drag.keepPlace()
            place(entry, others.toMutableList().apply { add(at + by, entry.id) })
        }
        return WaitingActs(
            edit = {
                    act(entry, QueueAction.EDIT)
                }
                    .takeIf {
                        free &&
                            if (entry.editsInPlace(connection)) controls.canEdit
                            else controls.canRecover
                    },
            send = {
                    if (acts) waiting.send(connection, entry) else act(entry, QueueAction.SEND_NOW)
                }
                    .takeIf { !session.running || acts && agent?.steer == true },
            canSend = free && !controls.folderRecovery.blocked && (acts || controls.canRecover),
            remove = { name: String ->
                    if (acts) waiting.remove(connection, entry, time, name)
                    else act(entry, QueueAction.REMOVE)
                }
                    .takeIf { free },
            up = { step(-1) }.takeIf { acts && at > 0 },
            down = { step(1) }.takeIf { acts && at < here.lastIndex },
        )
    }
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        listShape,
        look.group,
    ) {
        Column {
            if (
                !paused &&
                    here.any {
                        it.kind == "follow-up" && it.held != true && it.subagentWord() == null
                    }
            )
                RowsWait(
                    if (session.running) "Waits until it is done" else "Waits until you continue"
                )
            LazyColumn(
                Modifier.heightIn(max = waitingHeight(room)).testTag("waiting"),
                list,
            ) {
                itemsIndexed(rows, { _, entry -> entry.id }) { index, entry ->
                    val held = drag.row == entry.id
                    val reply = replies?.value?.get(entry.id)
                    val motion =
                        Modifier.animateItem(
                                placementSpec =
                                    if (held) null
                                    else spring(visibilityThreshold = IntOffset.VisibilityThreshold)
                            )
                            .held(drag, entry.id)
                            .background(if (held) look.quiet else look.group, listShape)
                    val removal = waiting.removal(entry.id)
                    when {
                        removal != null ->
                            RemovedRow(motion, entry.id, removal.name) {
                                waiting.undo(removal)
                            }
                        paused -> WaitingRow(motion, entry, index, null, reply = reply)
                        entry.id == controls.editing ->
                            EditedRow(
                                motion,
                                entry,
                                !controls.sending && !controls.dictating,
                                controls.editConflict,
                            ) {
                                controls.stopEditing()
                            }
                        entry.kind != "follow-up" ->
                            WaitingRow(motion, entry, index, null, reply = reply)
                        else ->
                            WaitingRow(
                                motion,
                                entry,
                                index,
                                actions(entry),
                                if (!acts || here.size < 2) Modifier
                                else Modifier.movedBy(drag, entry.id, ids) { place(entry, it) },
                                if (session.running) null
                                else entry.asDraft().attachmentProblem(agent),
                                reply,
                            )
                    }
                }
            }
        }
    }
}

/** Calls [show] when a message was added at the end. */
@Composable
private fun ShowNewest(ids: List<String>, show: suspend () -> Unit) {
    var seen by remember { mutableStateOf(ids.toSet()) }
    LaunchedEffect(ids) {
        val added = ids.last() !in seen
        seen = ids.toSet()
        if (added) show()
    }
}

/** What can be done with a row now. Null for what cannot. */
private class WaitingActs(
    val edit: (() -> Unit)?,
    val send: (() -> Unit)?,
    val canSend: Boolean,
    val remove: ((String) -> Unit)?,
    val up: (() -> Unit)?,
    val down: (() -> Unit)?,
)

/** What an entry waits for that is not what the others wait for. */
private fun statusOf(entry: QueueEntry) =
    when (entry.kind) {
        "steer" -> "Waiting for the agent"
        "follow-up" ->
            if (entry.held == true) "Delivery uncertain. Use Send now to retry." else null
        else -> "Waiting"
    }

internal fun QueueEntry.actionName(index: Int): String {
    val label = subagentWord()?.title ?: text.ifBlank { attachments.firstOrNull()?.name.orEmpty() }
    val message = "message ${index + 1}"
    return if (label.isBlank()) message
    else "$message, ${revealHidden(label.take(60).oneLine().trim()).text}"
}

@Composable
private fun WaitingRow(
    modifier: Modifier,
    entry: QueueEntry,
    index: Int,
    actions: WaitingActs?,
    hold: Modifier = Modifier,
    problem: String? = null,
    reply: QuickReply? = null,
) {
    val word = remember(entry) { entry.subagentWord() }
    Row(
        modifier.fillMaxWidth().padding(end = if (actions == null) 16.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RowText(
            entry,
            word,
            if (word != null) null else problem ?: statusOf(entry),
            problem != null,
            Modifier.weight(1f)
                .then(
                    if (actions == null || word != null) Modifier
                    else
                        Modifier.clickable(
                                actions.edit != null,
                                onClickLabel = "Change",
                                role = Role.Button,
                            ) {
                                actions.edit?.invoke()
                            }
                            .testTag("edit-${entry.id}")
                )
                .semantics(mergeDescendants = true) {
                    val moves =
                        listOfNotNull(
                            actions?.up?.let { act("Move up", it) },
                            actions?.down?.let { act("Move down", it) },
                        )
                    if (moves.isNotEmpty()) customActions = moves
                }
                .then(hold),
            reply,
        )
        if (actions == null) return@Row
        val name = entry.actionName(index)
        if (actions.send != null && word == null)
            TextButton(
                actions.send,
                Modifier.heightIn(min = touchTarget).testTag("now-${entry.id}").semantics {
                    contentDescription = "Send now, $name"
                },
                enabled = actions.canSend && problem == null,
            ) {
                Text("Send now")
            }
        IconAction(
            LineIcons.x,
            "Remove $name",
            "remove-${entry.id}",
            enabled = actions.remove != null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
            actions.remove?.invoke(name)
        }
    }
}

private fun act(label: String, action: () -> Unit) =
    CustomAccessibilityAction(label) {
        action()
        true
    }

@Composable
internal fun EditedRow(
    modifier: Modifier,
    entry: QueueEntry,
    canStop: Boolean,
    conflict: Boolean = false,
    stop: () -> Unit,
) {
    Row(
        modifier.fillMaxWidth().padding(end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (conflict) {
            Column(Modifier.weight(1f).padding(16.dp)) {
                MessageLine("Save again to replace this message.")
                if (entry.text.isNotEmpty())
                    Text(revealHidden(entry.text), inlineContent = marks, style = quietText)
                for (file in entry.attachments) Text(
                    revealHidden("Attachment · ${file.name}"),
                    inlineContent = marks,
                    style = quietText,
                )
            }
        } else
            RowText(
                entry,
                null,
                "You are changing it below",
                false,
                Modifier.weight(1f).semantics(mergeDescendants = true) {},
            )
        IconAction(LineIcons.x, "Stop changing it", "stop-editing", enabled = canStop) { stop() }
    }
}

@Composable
internal fun RowText(
    entry: QueueEntry,
    word: SubagentWord?,
    status: String?,
    problem: Boolean,
    modifier: Modifier,
    reply: QuickReply? = null,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val text =
        remember(entry, word) {
            if (word == null) revealHidden(entry.text.take(ROW_TEXT).oneLine())
            else {
                val kind = if (word.question) "Question" else "Report"
                revealHidden("$kind of ${word.title} is waiting")
            }
        }
    val files =
        when (val size = entry.attachments.size) {
            0 -> null
            1 -> "1 attachment"
            else -> "$size attachments"
        }
    Column(
        modifier.heightIn(min = 56.dp).padding(start = 16.dp, top = 8.dp, bottom = 8.dp),
        Arrangement.Center,
    ) {
        val sender =
            entry.from
                ?.takeIf { word == null }
                ?.let {
                    if (AwaySession.ofSender(it) == null) "From another session"
                    else "From a session on another computer"
                }
        val line = listOfNotNull(sender, status, files?.takeIf { text.isNotBlank() && !problem })
        if (line.isNotEmpty())
            Text(
                line.joinToString(" · "),
                Modifier.semantics { if (problem) liveRegion = LiveRegionMode.Polite },
                color = if (problem) MaterialTheme.colorScheme.error else muted,
                style = MaterialTheme.typography.bodySmall,
            )
        if (text.isNotBlank())
            Text(
                text,
                color = if (word == null) MaterialTheme.colorScheme.onSurface else muted,
                inlineContent = marks,
                maxLines = lineLimit,
                overflow = TextOverflow.Ellipsis,
                style = quietText,
            )
        else if (files != null) Text(files, style = quietText)
        if (reply != null) QuickReplyLine(reply)
    }
}

@Composable
internal fun RemovedRow(
    modifier: Modifier,
    id: String,
    name: String,
    dismiss: (() -> Unit)? = null,
    undo: () -> Unit,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "Removed",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = muted,
            style = quietText,
        )
        Text(" ·", Modifier.clearAndSetSemantics {}, color = muted, style = quietText)
        TextButton(
            undo,
            Modifier.heightIn(min = touchTarget).testTag("undo-$id").semantics {
                contentDescription = "Undo removal of $name"
            },
        ) {
            Text("Undo")
        }
        if (dismiss != null)
            TextButton(
                dismiss,
                Modifier.heightIn(min = touchTarget).testTag("dismiss-$id").semantics {
                    contentDescription = "Dismiss removal of $name"
                },
            ) {
                Text("Dismiss")
            }
    }
}
