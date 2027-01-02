package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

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
                val token = chip.saved?.local
                var picture: ImageBitmap? = null
                if (token != null && chip.kind == AttachmentKind.IMAGE) {
                    val preview by
                        produceState<ImageBitmap?>(null, token) {
                            value =
                                withContext(Dispatchers.IO) {
                                    try {
                                        input.machine.drafts.copies?.file(token)?.let {
                                            phonePicture(it, 160).asImageBitmap()
                                        }
                                    } catch (_: Exception) {
                                        null
                                    }
                                }
                        }
                    picture = preview
                }
                DraftAttachment(
                    chip,
                    index,
                    busy,
                    { input.putIn(chip) },
                    target
                        ?.takeIf { it.connection != null || chip.saved?.local == null }
                        ?.let { { input.retry(it, chip) } },
                    input.machine,
                    picture,
                ) {
                    input.remove(draft, chip)
                }
                val ready = chip.state as? ChipState.Ready
                if (ready != null && isMediaName(chip.name))
                    MediaFile(input.machine, MediaSource.Upload(ready.attachment.id), chip.name)
            }
        }
    }
}

private val attachmentWidth = 240.dp
private val thumbnailSide = 40.dp

@Composable
internal fun DraftAttachment(
    chip: UploadChip,
    index: Int,
    busy: Boolean,
    putIn: () -> Unit,
    retry: (() -> Unit)?,
    machine: MachineSessions? = null,
    picture: ImageBitmap? = null,
    remove: () -> Unit,
) {
    val state = chip.state
    val pasted = chip.pasted
    val note = chip.pageNote
    val name = if (pasted != null) "Pasted text" else note?.substringBefore('\n') ?: chip.name
    val size = fileSize(chip.size)
    var open by remember { mutableStateOf(false) }
    if (open && note != null) PagePicture(machine, chip, note) { open = false }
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
            ChipState.Preparing -> "$size · Preparing"
            ChipState.Local -> "$size · Saved on this phone"
            ChipState.Waiting -> "$size · Waiting"
            is ChipState.Uploading -> "Uploading ${fileSize(state.bytes)} of $size"
            is ChipState.Failed -> "$size · ${revealHidden(state.message).text}"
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
        Row(Modifier.padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            // One square for every attachment: a picture fills it, whatever its shape.
            Box(Modifier.size(thumbnailSide), contentAlignment = Alignment.Center) {
                if (picture != null)
                    Image(
                        picture,
                        null,
                        Modifier.matchParentSize()
                            .clip(MaterialTheme.shapes.small)
                            .testTag("attachment-picture-$index"),
                        contentScale = ContentScale.Crop,
                    )
                else
                    Icon(
                        if (chip.kind == AttachmentKind.IMAGE) LineIcons.image else LineIcons.file,
                        contentDescription = null,
                        Modifier.size(20.dp),
                        tint = colors.onSurfaceVariant,
                    )
            }
            Column(
                Modifier.weight(1f)
                    .then(
                        if (pasted == null && note == null) Modifier
                        else Modifier.heightIn(min = 48.dp).clickable { open = true }
                    )
                    .padding(start = 8.dp, end = 10.dp, top = 8.dp, bottom = 8.dp)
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
            if (
                (state is ChipState.Failed || state == ChipState.Local && retry != null) &&
                    chip.canRetry
            ) {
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
