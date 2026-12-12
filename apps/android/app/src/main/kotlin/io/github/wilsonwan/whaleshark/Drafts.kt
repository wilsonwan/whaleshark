package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*
import java.util.Locale

internal data class DraftKey(val machine: String, val session: String?)

internal class Draft(
    val text: String = "",
    val attempted: Int? = null,
    val attachments: List<Attachment> = emptyList(),
    val uncertainty: String? = null,
) {
    fun uncertain(warning: String) = Draft(text, attempted, attachments, warning)

    fun edit(value: String, limit: Int): Draft {
        val count = value.codePointCount(0, value.length)
        return if (count > limit) Draft(text, count, attachments)
        else Draft(value, attachments = attachments)
    }

    fun warning(subject: String, limit: Int) = attempted?.let {
        String.format(
            Locale.US,
            "%s are limited to %,d characters. You entered %,d.",
            subject,
            limit,
            it,
        )
    }

    val empty
        get() = text.isEmpty() && attempted == null && attachments.isEmpty()

    val sendable
        get() =
            attempted == null &&
                validMessage(text, attachments.isNotEmpty()) &&
                validAttachments(attachments)

    fun attachmentProblem(agent: Agent?): String? =
        when {
            !validAttachments(attachments) ->
                "Check attachment sizes, duplicates and the 10 attachment limit."
            attachments.any { it.kind == AttachmentKind.IMAGE } && agent?.images != true ->
                "The agent does not offer images. Remove images to send."
            attachments.any { it.kind == AttachmentKind.FILE } && agent?.files != true ->
                "The agent does not offer files. Remove files to send."
            else -> null
        }

    fun without(ids: Set<String>) = Draft(text, attempted, attachments.filterNot { it.id in ids })
}

internal class Drafts {
    private var entries by mutableStateOf<Map<DraftKey, Draft>>(emptyMap())
    private val empty = Draft()
    private val starts = mutableStateListOf<Start>()
    private var reserved by mutableStateOf(emptySet<DraftKey>())
    private var sending by mutableStateOf(emptySet<DraftKey>())

    fun reserved(key: DraftKey) = key in reserved

    fun sending(key: DraftKey) = key in sending

    fun beginSend(key: DraftKey) {
        sending += key
    }

    fun finishSend(key: DraftKey) {
        sending -= key
    }

    fun canReserve(key: DraftKey) =
        key !in entries &&
            !reserved(key) &&
            !sending(key) &&
            entries.size + reserved.size < 32 &&
            starts.none { it.protects(key) }

    fun reserve(key: DraftKey): Boolean {
        if (!canReserve(key)) return false
        reserved += key
        return true
    }

    fun release(key: DraftKey, recovery: Draft?) {
        reserved -= key
        if (recovery != null) this[key] = recovery
    }

    inner class Start(private val source: DraftKey) : AutoCloseable {
        @Volatile private var destination: DraftKey? = null

        init {
            starts.add(this)
        }

        fun created(id: String) {
            destination = DraftKey(source.machine, id)
        }

        fun protects(key: DraftKey) = key == source || key == destination

        override fun close() {
            starts.remove(this)
        }
    }

    operator fun get(key: DraftKey) = entries[key] ?: empty

    operator fun set(key: DraftKey, draft: Draft) {
        if (reserved(key)) return
        val next = entries - key
        entries =
            when {
                draft.empty -> next
                next.size + reserved.size == 32 -> {
                    val oldest =
                        next.keys.firstOrNull { candidate ->
                            !sending(candidate) && starts.none { it.protects(candidate) }
                        } ?: return
                    next - oldest + (key to draft)
                }
                else -> next + (key to draft)
            }
    }
}
