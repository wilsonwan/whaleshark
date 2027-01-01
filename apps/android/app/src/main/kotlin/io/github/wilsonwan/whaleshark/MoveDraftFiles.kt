package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

internal fun Draft.moveSummary(modern: Boolean): String? {
    if (empty) return null
    if (!modern) return "Draft text follows on this phone. Attachments stay here."
    val ready = mutableListOf<Attachment>()
    val left = mutableListOf<String>()
    for (chip in chips) {
        val file = chip.ready
        if (modern && file != null && validAttachments(ready + file)) ready.add(file)
        else left.add(chip.name)
    }
    return listOfNotNull(
            "Draft text follows on this phone.",
            "Ready files follow if available (50 MiB per message).".takeIf { ready.isNotEmpty() },
            ("Files staying here · " + left.joinToString()).takeIf { left.isNotEmpty() },
        )
        .joinToString(" ")
}

private suspend fun MachineSessions.readDraftFile(
    connection: Connected,
    file: Attachment,
): ByteArray? {
    val bytes = ByteArray(file.size.toInt())
    var offset = 0
    while (offset < bytes.size) {
        val length = minOf(MEDIA_PAGE_BYTES, bytes.size - offset)
        val result =
            actions.media(connection, MediaSource.Upload(file.id), offset.toLong(), length, file.id)
        if (result !is SessionResult.Success) return null
        val part = result.value
        if (part.size != file.size || part.data.size != length) return null
        part.data.copyInto(bytes, offset)
        offset += length
    }
    return bytes
}

internal suspend fun transferDraftFiles(
    source: MachineSessions,
    here: Connected,
    remote: MachineSessions,
    there: Connected,
    from: DraftKey,
    to: DraftKey,
): Map<UploadChip, Attachment> {
    val copied = mutableMapOf<UploadChip, Attachment>()
    for (chip in source.drafts[from].chips) {
        val file = chip.ready ?: continue
        if (!validAttachments(source.drafts[to].attachments + copied.values + file)) continue
        val bytes = source.readDraftFile(here, file) ?: continue
        val result =
            remote.actions.upload(
                there,
                file.name,
                file.size,
                bytes::inputStream,
                asFile = file.kind == AttachmentKind.FILE,
            ) {}
        if (result is SessionResult.Success && result.value.id != file.id)
            copied[chip] = result.value
    }
    return copied
}
