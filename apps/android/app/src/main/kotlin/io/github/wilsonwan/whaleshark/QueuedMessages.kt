package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

internal fun Attachment.description() =
    "${if (kind == AttachmentKind.IMAGE) "Image" else "File"} · $name · $size bytes"

@Composable
internal fun DraftAttachments(controls: ComposerState, draft: Draft, sending: Boolean) {
    for (file in draft.attachments) {
        Surface(
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.secondaryContainer,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f).padding(horizontal = 8.dp)) { Revealed(file.description()) }
                TextButton(
                    onClick = { controls.removeAttachment(draft, file) },
                    enabled = !sending,
                    modifier =
                        Modifier.heightIn(min = 48.dp).semantics {
                            contentDescription = "Remove ${revealHidden(file.name).text}"
                        },
                ) {
                    Text("Remove")
                }
            }
        }
    }
}

@Composable
internal fun QueuedMessages(
    controls: ComposerState,
    session: EntityData.Session,
    connection: Connected,
    agent: Agent?,
) {
    if (session.queue == null) return
    val queue = controls.machine.queue
    val result = queue.current(controls, connection) ?: return
    if (result is SessionResult.Failure) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { MessageLine(result.displayMessage()) }
            Action("Try again", "retry-queue") { queue.refresh(controls, connection) }
        }
        return
    }
    val entries = (result as SessionResult.Success).value
    if (entries.isEmpty()) return
    var expanded by remember(controls) { mutableStateOf(false) }
    Text(
        "Queued messages",
        Modifier.semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
    )
    if (
        (session.state == SessionState.STOPPED || session.state == SessionState.ERROR) &&
            entries.any { it.kind == "follow-up" }
    )
        Text("Queued messages are waiting.")
    for (entry in if (expanded) entries else entries.take(3)) {
        QueueTitle(entry)
        if (entry.kind == "steer") Text("Waiting for the agent")
        if (entry.kind != "follow-up") continue
        val free = !controls.busy(Operation.UNQUEUE)
        val recover = free && controls.canRecover
        val problem = if (!session.running) entry.asDraft().attachmentProblem(agent) else null
        fun act(action: QueueAction) = controls.unqueue(connection, session.agent, entry, action)
        Row {
            Action("Edit", "edit-${entry.id}", recover) { act(QueueAction.EDIT) }
            if (!session.running)
                Action("Send now", "now-${entry.id}", recover && problem == null) {
                    act(QueueAction.SEND_NOW)
                }
            Action("Remove", "remove-${entry.id}", free) { act(QueueAction.REMOVE) }
        }
        problem?.let { MessageLine(it) }
    }
    if (!expanded && entries.size > 3)
        Action("${entries.size - 3} more", "more-queued") { expanded = true }
}

@Composable
private fun QueueTitle(entry: QueueEntry) {
    val title =
        when (entry.kind) {
            "steer" -> "Steering:"
            "follow-up" -> "Follow-up:"
            else -> "Queued:"
        }
    val count =
        when (val size = entry.attachments.size) {
            0 -> ""
            1 -> "+1 attachment"
            else -> "+$size attachments"
        }
    val text = remember(entry.text) { revealHidden(entry.text) }
    val label =
        remember(entry) {
            val kind = if (title == "Queued:") "Queued: ${revealHidden(entry.kind).text}" else title
            listOf(kind, text.text, count).filter { it.isNotEmpty() }.joinToString(" ")
        }
    var expanded by remember(entry) { mutableStateOf(false) }
    var overflow by remember(entry) { mutableStateOf(false) }
    Column(Modifier.clearAndSetSemantics { contentDescription = label }) {
        Text(title, style = MaterialTheme.typography.labelLarge)
        if (text.isNotEmpty())
            Text(
                text,
                inlineContent = marks,
                maxLines = if (expanded) Int.MAX_VALUE else 3,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = {
                    overflow = it.hasVisualOverflow || it.isLineEllipsized(it.lineCount - 1)
                },
            )
        if (count.isNotEmpty()) Text(count)
    }
    if (overflow && !expanded) Action("Show more", "show-queued-${entry.id}") { expanded = true }
}
