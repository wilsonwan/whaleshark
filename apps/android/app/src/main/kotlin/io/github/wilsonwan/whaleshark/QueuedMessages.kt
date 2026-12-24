package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
import io.github.wilsonwan.whaleshark.theme.LineIcons

private fun description(kind: AttachmentKind, name: String, size: Long) =
    "${if (kind == AttachmentKind.IMAGE) "Image" else "File"} · $name · $size bytes"

internal fun Attachment.description() = description(kind, name, size)

@Composable
internal fun DraftAttachments(input: MessageInput, draft: Draft, busy: Boolean) {
    if (draft.chips.isEmpty() && draft.excerpts.isEmpty()) return
    Row(
        Modifier.fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(start = 8.dp, top = 8.dp, end = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        for ((index, excerpt) in draft.excerpts.withIndex()) key(excerpt) {
            ExcerptChip(excerpt, index, !busy) { input.remove(draft, excerpt) }
        }
        for ((index, chip) in draft.chips.withIndex()) key(chip) {
            DraftAttachment(input, draft, chip, index, busy)
        }
    }
}

private val attachmentWidth = 240.dp

@Composable
private fun DraftAttachment(
    input: MessageInput,
    draft: Draft,
    chip: UploadChip,
    index: Int,
    busy: Boolean,
) {
    val state = chip.state
    val size = fileSize(chip.size)
    val status =
        when (state) {
            ChipState.Waiting -> "Waiting"
            is ChipState.Uploading -> "Uploading ${fileSize(state.bytes)} of $size"
            is ChipState.Failed -> revealHidden(state.message).text
            is ChipState.Ready -> "$size · Attachment ready"
            is ChipState.Gone -> "No longer on the computer"
        }
    val colors = MaterialTheme.colorScheme
    Surface(
        Modifier.width(attachmentWidth),
        shape = MaterialTheme.shapes.large,
        color = colors.surfaceContainerHighest,
    ) {
        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                if (chip.kind == AttachmentKind.IMAGE) LineIcons.image else LineIcons.file,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = colors.onSurfaceVariant,
            )
            Column(
                Modifier.weight(1f).padding(horizontal = 10.dp, vertical = 8.dp).semantics(
                    mergeDescendants = true
                ) {
                    if (state !is ChipState.Waiting) liveRegion = LiveRegionMode.Polite
                }
            ) {
                Text(
                    revealHidden(chip.name),
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.labelLarge,
                )
                Text(
                    status,
                    color =
                        if (state is ChipState.Failed) colors.error else colors.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (state is ChipState.Failed) {
                val target = input.attachmentTarget()
                IconAction(
                    LineIcons.refreshCw,
                    "Try again",
                    "retry-attachment-$index",
                    enabled = !busy && target != null,
                ) {
                    if (target != null) input.retry(target, chip)
                }
            }
            IconAction(
                LineIcons.x,
                "Remove ${revealHidden(chip.name).text}",
                "remove-attachment-$index",
                enabled = !busy,
            ) {
                input.remove(draft, chip)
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
        FailureLine(result.displayMessage(), "retry-queue") { queue.refresh(controls, connection) }
        return
    }
    val entries = (result as SessionResult.Success).value
    if (entries.isEmpty()) return
    var expanded by remember(controls) { mutableStateOf(false) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Text(
        "Queued messages",
        Modifier.semantics { heading() },
        color = muted,
        style = MaterialTheme.typography.labelMedium,
    )
    if (
        (session.state == SessionState.STOPPED || session.state == SessionState.ERROR) &&
            entries.any { it.kind == "follow-up" }
    )
        Text(
            "Queued messages are waiting.",
            color = muted,
            style = MaterialTheme.typography.bodySmall,
        )
    val editing = controls.editing
    val whole = expanded || entries.drop(3).any { it.id == editing }
    for (entry in if (whole) entries else entries.take(3)) {
        val free = !controls.busy(Operation.UNQUEUE)
        val word = remember(entry) { entry.subagentWord() }
        if (word != null) {
            SubagentWordLine(word) {
                if (entry.kind == "follow-up")
                    IconAction(LineIcons.x, "Remove", "remove-${entry.id}", enabled = free) {
                        controls.unqueue(connection, session.agent, entry, QueueAction.REMOVE)
                    }
            }
            continue
        }
        val recover = free && controls.canRecover
        val problem = if (!session.running) entry.asDraft().attachmentProblem(agent) else null
        fun act(action: QueueAction) = controls.unqueue(connection, session.agent, entry, action)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                QueueTitle(entry)
                val status =
                    when {
                        entry.kind == "steer" -> "Waiting for the agent"
                        entry.id == editing -> "You are changing it below"
                        else -> null
                    }
                if (status != null)
                    Text(
                        status,
                        color = muted,
                        style = MaterialTheme.typography.bodySmall,
                    )
            }
            if (entry.id == editing)
                IconAction(
                    LineIcons.x,
                    "Stop changing it",
                    "stop-editing",
                    enabled = !controls.sending && !controls.dictating,
                ) {
                    controls.stopEditing()
                }
            else if (entry.kind == "follow-up") {
                IconAction(LineIcons.pencil, "Edit", "edit-${entry.id}", enabled = recover) {
                    act(QueueAction.EDIT)
                }
                if (!session.running)
                    IconAction(
                        LineIcons.arrowUp,
                        "Send now",
                        "now-${entry.id}",
                        enabled = recover && problem == null,
                    ) {
                        act(QueueAction.SEND_NOW)
                    }
                IconAction(LineIcons.x, "Remove", "remove-${entry.id}", enabled = free) {
                    act(QueueAction.REMOVE)
                }
            }
        }
        if (entry.kind == "follow-up") problem?.let { MessageLine(it) }
    }
    if (!whole && entries.size > 3)
        Chip("${entries.size - 3} more", "more-queued") { expanded = true }
}

@Composable
private fun SubagentWordLine(word: SubagentWord, end: @Composable () -> Unit) {
    val kind = if (word.question) "Question" else "Report"
    val line = remember(word) { revealHidden("$kind of ${word.title} is waiting") }
    Row(Modifier.heightIn(min = touchTarget), verticalAlignment = Alignment.CenterVertically) {
        Text(
            line,
            Modifier.weight(1f).clearAndSetSemantics { contentDescription = line.text },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            inlineContent = marks,
            maxLines = lineLimit,
            overflow = TextOverflow.Ellipsis,
            style = quietText,
        )
        end()
    }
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
        Text(
            title,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelMedium,
        )
        if (text.isNotEmpty())
            Text(
                text,
                inlineContent = marks,
                maxLines = if (expanded) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = {
                    overflow = it.hasVisualOverflow || it.isLineEllipsized(it.lineCount - 1)
                },
            )
        if (count.isNotEmpty()) Text(count)
    }
    if (overflow && !expanded) Chip("Show more", "show-queued-${entry.id}") { expanded = true }
}
