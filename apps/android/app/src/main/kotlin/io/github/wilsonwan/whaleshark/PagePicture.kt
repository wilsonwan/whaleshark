package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MEDIA
import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.protocol.MediaSource
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

private suspend fun UploadChip.pictureBytes(machine: MachineSessions?): ByteArray? {
    pagePicture?.let {
        return it
    }
    val connection = machine?.connection ?: return null
    if (MEDIA !in connection.features || size > ProtocolLimits.MAX_IMAGE_BYTES) return null
    val id = ready?.id ?: return null
    val bytes = ByteArray(size.toInt())
    var offset = 0
    while (offset < bytes.size) {
        val length = minOf(bytes.size - offset, MEDIA_PAGE_BYTES)
        val reply =
            machine.actions.media(connection, MediaSource.Upload(id), offset.toLong(), length, id)
        val part = (reply as? SessionResult.Success)?.value ?: return null
        if (part.size != size || part.data.size != length) return null
        part.data.copyInto(bytes, offset)
        offset += length
    }
    return bytes
}

@Composable
internal fun PagePicture(
    machine: MachineSessions?,
    chip: UploadChip,
    note: String,
    close: () -> Unit,
) {
    val page =
        remember(note) {
            runCatching {
                Json.parseToJsonElement(note.lines().dropLast(1).last()).jsonObject
            }
                .getOrNull()
        }
    var missing by remember(chip) { mutableStateOf(false) }
    val picture by
        produceState<DecodedPicture?>(null, chip) {
            val data = chip.pictureBytes(machine)
            if (data != null)
                value =
                    withContext(Dispatchers.Default) {
                        decodePicture(data, PictureRoom(MAX_STILL_SIDE, MAX_STILL_SIDE))
                    }
            missing = value == null
        }
    AlertDialog(
        onDismissRequest = close,
        title = {
            Text(page?.text("title").orEmpty().ifBlank { "Page picture" }.marked(), maxLines = 2)
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                picture?.let {
                    Image(
                        it.bitmap.asImageBitmap(),
                        "Marked page",
                        Modifier.fillMaxWidth().heightIn(max = 320.dp),
                    )
                }
                if (missing) Text("The picture is unavailable.")
                Text(revealHidden(note.substringBeforeLast(PAGE_DATA)), inlineContent = marks)
                val points = page?.get("points")?.jsonArray?.size ?: 0
                val regions = page?.get("regions")?.jsonArray?.size ?: 0
                Text(
                    "Points $points · Regions $regions · Elements 0 · Drawings 0 · Style changes 0"
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = close,
                modifier = Modifier.heightIn(min = 48.dp).testTag("close-picture-note"),
            ) {
                Text("Close")
            }
        },
    )
}
