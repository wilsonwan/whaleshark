package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.UploadRefused
import kotlinx.coroutines.*

internal const val INCOMPATIBLE = "Choose an agent that takes these attachments or remove them."

internal fun Agent?.takes(kind: AttachmentKind) =
    if (kind == AttachmentKind.IMAGE) this?.images == true else this?.files == true

internal sealed interface ChipState {
    data object Waiting : ChipState

    class Uploading(val bytes: Long) : ChipState

    class Failed(val message: String) : ChipState

    /** [since] is when the server had the file, in milliseconds since the epoch. */
    class Ready(val attachment: Attachment, val since: Long = System.currentTimeMillis()) :
        ChipState

    /** The server no longer has the file, and the message goes without it. */
    class Gone(val attachment: Attachment) : ChipState
}

internal class UploadChip
private constructor(
    private var source: PickedFile?,
    initial: ChipState,
    /** Whether an earlier message holds the file, which therefore stays on the server. */
    val again: Boolean = false,
    val pasted: String? = source?.pasted,
    private val local: InterruptedFile? = source?.let {
        InterruptedFile(it.name, it.kind, it.size)
    },
) {
    constructor(
        file: InterruptedFile
    ) : this(null, ChipState.Failed("Upload stopped. Attach it again."), local = file)

    constructor(file: PickedFile) : this(file, ChipState.Waiting)

    constructor(
        pending: String
    ) : this(pastedFile(pending), ChipState.Failed("The upload was interrupted. Try again."))

    constructor(
        attachment: Attachment,
        again: Boolean = false,
    ) : this(null, ChipState.Ready(attachment), again)

    constructor(
        saved: SavedFile
    ) : this(
        null,
        if (saved.again || System.currentTimeMillis() - saved.since < KEPT_BY_SERVER_MS)
            ChipState.Ready(saved.attachment, saved.since)
        else ChipState.Gone(saved.attachment),
        saved.again,
        saved.pasted,
    )

    var state by mutableStateOf(initial)
        private set

    val interrupted
        get() = if (saved == null && pasted == null) local else null

    val canRetry
        get() = source != null || pasted != null

    private var expired: SavedFile? = null

    init {
        if (initial is ChipState.Gone && pasted != null) losePaste(initial.attachment)
    }

    private fun losePaste(attachment: Attachment) {
        expired = SavedFile(attachment, 0, pasted = pasted)
        state = ChipState.Failed("No longer on the computer")
    }

    var pasteRange: TextRange? = null
    val shared = source?.takeIf { it.shared }
    private var job: Job? = null
    val ready
        get() = (state as? ChipState.Ready)?.attachment

    val gone
        get() = state is ChipState.Gone

    val saved
        get() =
            when (val state = state) {
                is ChipState.Ready -> SavedFile(state.attachment, state.since, again, pasted)
                is ChipState.Gone -> SavedFile(state.attachment, 0)
                else -> expired
            }

    private val stored
        get() = saved?.attachment

    val name
        get() = stored?.name ?: checkNotNull(local).name

    val size
        get() = stored?.size ?: checkNotNull(local).size

    val kind
        get() = stored?.kind ?: checkNotNull(local).kind

    fun lose() {
        val attachment = ready ?: return
        if (pasted != null) losePaste(attachment) else state = ChipState.Gone(attachment)
    }

    fun rejection(all: List<UploadChip>, agent: Agent?): String? {
        val others = all.filterNot { it.gone }
        return when {
            others.size >= Limits.MAX_MESSAGE_ATTACHMENTS -> "Only 10 attachments fit in a message."
            name.codePointCount(0, name.length) !in 1..Limits.MAX_ATTACHMENT_NAME_LENGTH ->
                "Choose a name of 1 to 255 characters."
            size < 0 -> "The size is unknown."
            !agent.takes(kind) -> INCOMPATIBLE
            kind == AttachmentKind.IMAGE && size > Limits.MAX_IMAGE_BYTES ->
                "Images are limited to 5 MiB."
            size > Limits.MAX_FILE_BYTES -> "Files are limited to 20 MiB."
            others.sumOf { it.size } + size > Limits.MAX_MESSAGE_ATTACHMENT_BYTES ->
                "Attachments are limited to 50 MiB altogether."
            else -> null
        }
    }

    fun followEdit(before: String, text: String, replaced: TextRange?) {
        val range = pasteRange ?: return
        if (range.max > before.length) {
            pasteRange = null
            return
        }
        val first = replaced?.min ?: before.commonPrefixWith(text).length
        if (first >= range.max) return
        val shift = text.length - before.length
        val start = range.min + shift
        val after =
            if (replaced != null) range.min >= replaced.max
            else
                start >= first &&
                    text.regionMatches(start, before, range.min, before.length - range.min)
        pasteRange =
            if (after) TextRange(start, range.max + shift) else TextRange(minOf(first, range.min))
    }

    fun upload(
        machine: MachineSessions,
        connection: Connected,
        refused: () -> Unit = {},
        agent: () -> String?,
    ) {
        val file = source ?: pasted?.let(::pastedFile) ?: return
        if (job != null) return
        val retry = state is ChipState.Failed
        state = ChipState.Waiting
        job =
            machine.scope.launch {
                machine.uploads++
                try {
                    val result =
                        machine.actions.upload(
                            connection,
                            file.name,
                            file.size,
                            {
                                val current = agent()?.let { machine.agents.agent(connection, it) }
                                if (!current.takes(file.kind))
                                    throw UploadRefused(SessionResult.Failure(INCOMPATIBLE))
                                file.open(retry)
                            },
                        ) { bytes ->
                            state = ChipState.Uploading(bytes)
                        }
                    when (result) {
                        is SessionResult.Success -> {
                            pasteRange = null
                            state = ChipState.Ready(result.value)
                            file.release()
                            source = null
                        }
                        is SessionResult.Failure -> {
                            state = ChipState.Failed(result.message)
                            refused()
                        }
                    }
                } catch (cancelled: CancellationException) {
                    state = ChipState.Failed("The upload was interrupted. Try again.")
                    throw cancelled
                } finally {
                    machine.uploads--
                    job = null
                }
            }
    }

    fun discard() {
        job?.cancel()
        source?.release()
        source = null
    }
}

/** The server keeps an attachment that is on no message for an hour. */
private const val KEPT_BY_SERVER_MS = 60 * 60_000L

internal data class AttachmentTarget(
    val input: MessageInput,
    val connection: Connected,
    val location: SuggestionTarget,
    val agent: Agent,
    val draft: Draft,
    val revision: Int,
)
