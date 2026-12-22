package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*
import java.util.Locale

internal data class DraftKey(val machine: String, val session: String?)

internal class Draft(
    val text: String = "",
    val attempted: Int? = null,
    attachments: List<Attachment> = emptyList(),
    val chips: List<UploadChip> = attachments.map(::UploadChip),
) {
    val attachments
        get() = chips.mapNotNull { it.ready }

    fun withChips(next: List<UploadChip>) = Draft(text, attempted, chips = next)

    fun edit(value: String, limit: Int): Draft {
        val count = value.codePointCount(0, value.length)
        return if (count > limit) Draft(text, count, chips = chips) else Draft(value, chips = chips)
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
        get() = text.isEmpty() && attempted == null && chips.isEmpty()

    val sendable
        get() =
            attempted == null &&
                chips.all { it.ready != null } &&
                validMessage(text, chips.isNotEmpty()) &&
                validAttachments(attachments)

    fun attachmentProblem(agent: Agent?): String? =
        when {
            chips.any { it.state is ChipState.Waiting || it.state is ChipState.Uploading } ->
                "Waiting for uploads"
            chips.any { it.state is ChipState.Failed } -> "Remove the attachments that failed"
            !validAttachments(attachments) ->
                "Check attachment sizes, duplicates and the 10 attachment limit."
            chips.any { !agent.takes(it.kind) } -> INCOMPATIBLE
            else -> null
        }

    fun without(ids: Set<String>) = withChips(chips.filterNot { it.ready?.id in ids })
}

internal class Drafts {
    val answers = HalfAnswers()
    val forge = io.github.wilsonwan.whaleshark.forge.ForgeWork()
    private var entries by mutableStateOf<Map<DraftKey, Draft>>(emptyMap())
    val warnings = mutableStateMapOf<DraftKey, String>()
    private val empty = Draft()
    private val newEdits = mutableMapOf<String, Long>()

    fun editVersion(key: DraftKey) = newEdits[key.machine] ?: 0L

    fun protected(key: DraftKey) = reserved(key) || sending(key) || starts.any { it.protects(key) }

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

    fun removeMachine(id: String) {
        answers.removeMachine(id)
        entries
            .filterKeys { it.machine == id }
            .values
            .forEach { it.chips.forEach(UploadChip::discard) }
        entries = entries.filterKeys { it.machine != id }
        warnings.keys.removeAll { it.machine == id }
        newEdits.remove(id)
    }

    operator fun set(key: DraftKey, draft: Draft) {
        if (reserved(key)) return
        val next = entries - key
        val updated =
            when {
                draft.empty -> next
                next.size + reserved.size == 32 -> {
                    val oldest =
                        next.keys.firstOrNull { candidate ->
                            !sending(candidate) && starts.none { it.protects(candidate) }
                        } ?: return
                    next.getValue(oldest).chips.forEach(UploadChip::discard)
                    next - oldest + (key to draft)
                }
                else -> next + (key to draft)
            }
        this[key].chips.filterNot { it in draft.chips }.forEach(UploadChip::discard)
        if (key.session == null) newEdits[key.machine] = editVersion(key) + 1
        entries = updated
    }
}
