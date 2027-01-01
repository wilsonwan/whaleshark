package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits

/** Feature of servers that change a queued message in its place. */
const val QUEUE_EDITS = "queue-edits"
const val QUEUE_ACTION_REVISIONS = "queue-action-revisions"
const val QUEUED_FILE_REUSE = "queued-file-reuse"
const val HELD_MESSAGES = "held-messages"
const val QUEUE_REVISIONS = "queue-revisions"

/** Feature of servers that move a queued message, send it during a turn and put it back. */
const val QUEUE_ACTIONS = "queue-actions"

const val MESSAGE_SECRETS = "message-secrets"
/** Feature of servers that take a message with a key only once, however often it is sent. */
const val MESSAGE_KEYS = "message-keys"

enum class Delivery(val wire: String) {
    START("start"),
    STEER("steer"),
    QUEUE("queue"),
}

enum class AttachmentKind {
    IMAGE,
    FILE,
    AUDIO,
}

data class Attachment(
    val id: String,
    val kind: AttachmentKind,
    val name: String,
    val size: Long,
    val mediaType: String?,
    /** The length of a recording's sound, in milliseconds; null for other kinds. */
    val durationMs: Long? = null,
)

data class QueueEntry(
    val id: String,
    val kind: String,
    val text: String,
    val at: Long,
    val attachments: List<Attachment>,
    /** The session that sent it, or null for the person. */
    val from: String? = null,
    val revision: Long? = null,
    val held: Boolean? = null,
    val reused: List<String>? = null,
)

/**
 * What the server queued for a subagent, or for a session that an agent started for the person: the
 * report of its turn, or its [question].
 */
data class SubagentWord(val title: String, val question: Boolean)

private val wordStarts = listOf("Subagent \"", "Session \"")

/** Null for every other entry. */
fun QueueEntry.subagentWord(): SubagentWord? = subagentWord(from, text)

fun subagentWord(from: String?, text: String): SubagentWord? {
    val start = wordStarts.find(text::startsWith)
    if (from == null || start == null) return null
    val closing = "\" ($from) "
    val end = text.indexOf(closing)
    if (end == -1) return null
    val title = text.substring(start.length, end)
    val at = end + closing.length
    return when {
        text.startsWith("ended its turn: ", at) -> SubagentWord(title, question = false)
        text.startsWith("is waiting for an answer to question ", at) ->
            SubagentWord(title, question = true)
        else -> null
    }
}

internal val queueId = Regex("[A-Za-z0-9-]{1,${Limits.MAX_QUEUE_ENTRY_ID_LENGTH}}")
internal val attachmentId = Regex("[A-Za-z0-9-]{1,${Limits.MAX_ATTACHMENT_ID_LENGTH}}")
internal val imageTypes = setOf("image/png", "image/jpeg", "image/gif", "image/webp")

internal fun Fields.attachments(): List<Attachment> {
    if ("attachments" !in json) return emptyList()
    return list("attachments", read = ::readAttachment)
}

internal fun readAttachment(f: Fields): Attachment {
    val id = f.string("id")
    if (!attachmentId.matches(id)) invalid(f.at("id"), "invalid attachment id")
    val type = f.orNull("mediaType", ::readString)
    val kind = f.enum<AttachmentKind>("kind")
    val allowed = if (kind == AttachmentKind.AUDIO) setOf("audio/wav") else imageTypes
    if (type != null && type !in allowed) invalid(f.at("mediaType"), "unknown media type")
    return Attachment(
        id,
        kind,
        f.text("name", Limits.MAX_ATTACHMENT_NAME_LENGTH),
        f.count("size"),
        type,
        if (kind == AttachmentKind.AUDIO) f.count("durationMs") else null,
    )
}

internal fun readQueueEntry(f: Fields): QueueEntry {
    val id = f.string("id")
    if (!queueId.matches(id)) invalid(f.at("id"), "invalid queue entry id")
    val attachments = f.attachments()
    val text = f.string("text")
    if (!validMessage(text, attachments.isNotEmpty())) invalid(f.at("text"), "invalid message")
    return QueueEntry(
        id,
        f.text("kind", Limits.MAX_QUEUE_ENTRY_KIND_LENGTH),
        text,
        f.count("at"),
        attachments,
        f.optional("from") { _, _ ->
            f.fields("from").text("session", Limits.MAX_ENTITY_ID_LENGTH)
        },
        f.optional("revision", ::readCount),
        f.optional("held", ::readBoolean),
        f.optional("reused") { value, path ->
            readArray(value, path).mapIndexed { index, id -> readString(id, "$path[$index]") }
        },
    )
}

internal fun validAttachmentIds(ids: List<String>) =
    ids.size <= Limits.MAX_MESSAGE_ATTACHMENTS &&
        ids.all(attachmentId::matches) &&
        ids.distinct().size == ids.size

const val LARGE_ATTACHMENTS = "large-attachments"

data class AttachmentLimits(
    val count: Int,
    val image: Int,
    val file: Int,
    val total: Int,
)

val legacyAttachments = AttachmentLimits(10, 5 * 1024 * 1024, 20 * 1024 * 1024, 50 * 1024 * 1024)
val largeAttachments =
    AttachmentLimits(
        Limits.MAX_MESSAGE_ATTACHMENTS,
        Limits.MAX_IMAGE_BYTES,
        Limits.MAX_FILE_BYTES,
        Limits.MAX_MESSAGE_ATTACHMENT_BYTES,
    )

fun attachmentLimits(features: Collection<String>) =
    if (LARGE_ATTACHMENTS in features) largeAttachments else legacyAttachments

fun validAttachments(attachments: List<Attachment>, limits: AttachmentLimits = largeAttachments) =
    attachments.size <= limits.count &&
        validAttachmentIds(attachments.map { it.id }) &&
        attachments.all {
            val max =
                when (it.kind) {
                    AttachmentKind.IMAGE -> limits.image.toLong()
                    AttachmentKind.AUDIO -> MAX_RECORDING_BYTES
                    AttachmentKind.FILE -> limits.file.toLong()
                }
            it.size in 0L..max
        } &&
        attachments.sumOf { it.size } <= limits.total
