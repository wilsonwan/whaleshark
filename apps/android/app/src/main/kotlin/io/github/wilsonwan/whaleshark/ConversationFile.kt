package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.withContext

internal suspend fun ConversationSource.uploadTo(
    destination: MachineSessions,
    target: AttachmentTarget,
    row: Suggestion,
    eligible: () -> Boolean,
): SessionResult<Attachment> {
    val changed = SessionResult.Failure("The connection or draft changed. Try again.")
    val online = target.connection ?: return changed
    val pages = mutableListOf<String>()
    var before: Long? = null
    var size = row.label.encodeToByteArray().size.toLong()
    while (true) {
        if (!current(destination) || !eligible()) return changed
        val result = machine.actions.timelinePage(connection, id, before)
        if (result is SessionResult.Failure) return result
        val page = (result as SessionResult.Success).value
        val text = buildString {
            for (item in page.items) {
                when (val message = item.content) {
                    is ItemContent.User ->
                        if (message.news == null) {
                            val speaker =
                                when {
                                    message.automatic != null -> "Automation"
                                    message.from != null && message.forwarded == null ->
                                        "Session ${message.from}"
                                    else -> "User"
                                }
                            append("\n\n").append(speaker).append(":\n").append(message.text)
                        }
                    is ItemContent.Agent ->
                        append("\n\n").append(message.author).append(":\n").append(message.text)
                    else -> Unit
                }
            }
        }
        pages.add(text)
        size += text.encodeToByteArray().size
        if (size > ProtocolLimits.MAX_FILE_BYTES)
            return SessionResult.Failure("The conversation is too large to attach as a file.")
        if (!page.older) break
        val next = page.items.firstOrNull()?.seq
        if (next == null || next >= (before ?: Long.MAX_VALUE))
            return SessionResult.Failure("Could not read the whole conversation.")
        before = next
    }
    val name = if (row.kind == SuggestionKind.SIDE) "Side chat.txt" else "Conversation.txt"
    val bytes =
        withContext(destination.worker) {
            pages.asReversed().joinToString("", prefix = row.label).encodeToByteArray()
        }
    if (!current(destination) || !eligible()) return changed
    val file = PickedFile(name, size, false) { bytes.inputStream() }
    UploadChip(file).rejection(target.draft.chips, target.agent)?.let {
        return SessionResult.Failure(it)
    }
    destination.uploads++
    return try {
        destination.actions.upload(online, name, size, { file.open() }, asFile = true) {}
    } finally {
        destination.uploads--
    }
}
