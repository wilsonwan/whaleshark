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
