package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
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
            ExcerptChip(
                excerpt,
                index,
                !busy,
                { input.opened = OpenedExcerpt(index, excerpt) },
            ) {
                input.remove(draft, excerpt)
            }
        }
        for ((index, chip) in draft.chips.withIndex()) key(chip) {
            val target = input.attachmentTarget()
            Column(Modifier.width(attachmentWidth)) {
                DraftAttachment(
                    chip,
                    index,
                    busy,
                    { input.putIn(chip) },
                    target?.let { { input.retry(it, chip) } },
                    { input.remove(draft, chip) },
                )
                val ready = chip.state as? ChipState.Ready
                if (ready != null && isMediaName(chip.name))
                    MediaFile(input.machine, MediaSource.Upload(ready.attachment.id), chip.name)
            }
        }
    }
}

private val attachmentWidth = 240.dp

@Composable
internal fun DraftAttachment(
    chip: UploadChip,
    index: Int,
    busy: Boolean,
    putIn: () -> Unit,
    retry: (() -> Unit)?,
    remove: () -> Unit,
) {
    val state = chip.state
    val pasted = chip.pasted
    val name = if (pasted == null) chip.name else "Pasted text"
    val size = fileSize(chip.size)
    var open by remember { mutableStateOf(false) }
    if (open && pasted != null) {
        AlertDialog(
            onDismissRequest = { open = false },
            title = { Text(name) },
            text = {
                val chunks = remember(pasted) { wrappedChunks(pasted) }
                LazyColumn {
                    items(chunks.size) { index ->
                        Text(
                            revealHidden(chunks[index]),
                            inlineContent = marks,
                            style = codeStyle(MaterialTheme.typography.bodyMedium),
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        open = false
                        putIn()
                    },
                    enabled = !busy,
                ) {
                    Text("Put in the message")
                }
            },
            dismissButton = { TextButton(onClick = { open = false }) { Text("Close") } },
        )
    }
    val status =
        when (state) {
            ChipState.Waiting -> "Waiting"
            is ChipState.Uploading -> "Uploading ${fileSize(state.bytes)} of $size"
            is ChipState.Failed -> revealHidden(state.message).text
            is ChipState.Ready ->
                if (pasted == null) "$size · Attachment ready"
                else
                    remember(pasted) {
                        val lines = pasted.lineSequence().count()
                        if (lines == 1) "1 line" else "$lines lines"
                    }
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
                Modifier.weight(1f)
                    .then(if (pasted == null) Modifier else Modifier.clickable { open = true })
                    .padding(horizontal = 10.dp, vertical = 8.dp)
                    .semantics(mergeDescendants = true) {
                        if (state !is ChipState.Waiting) liveRegion = LiveRegionMode.Polite
                    }
            ) {
                Text(
                    revealHidden(name),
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
            if (state is ChipState.Failed && chip.canRetry) {
                IconAction(
                    LineIcons.refreshCw,
                    "Try again",
                    "retry-attachment-$index",
                    enabled = !busy && retry != null,
                ) {
                    retry?.invoke()
                }
            }
            IconAction(
                LineIcons.x,
                "Remove ${revealHidden(name).text}",
                "remove-attachment-$index",
                enabled = !busy,
            ) {
                remove()
            }
        }
    }
}
