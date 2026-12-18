package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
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

    class Ready(val attachment: Attachment) : ChipState
}

internal class UploadChip private constructor(private var source: PickedFile?, initial: ChipState) {
    constructor(file: PickedFile) : this(file, ChipState.Waiting)

    constructor(attachment: Attachment) : this(null, ChipState.Ready(attachment))

    var state by mutableStateOf(initial)
        private set

    private val localName = source?.name
    private val localSize = source?.size
    private val localKind = if (source?.image == true) AttachmentKind.IMAGE else AttachmentKind.FILE
    val shared = source?.takeIf { it.shared }
    private var job: Job? = null
    val ready
        get() = (state as? ChipState.Ready)?.attachment

    val name
        get() = ready?.name ?: checkNotNull(localName)

    val size
        get() = ready?.size ?: checkNotNull(localSize)

    val kind
        get() = ready?.kind ?: localKind

    fun rejection(others: List<UploadChip>, agent: Agent?): String? =
        when {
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

    fun upload(machine: MachineSessions, connection: Connected, agent: () -> String?) {
        val file = source ?: return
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
                                if (!current.takes(localKind))
                                    throw UploadRefused(SessionResult.Failure(INCOMPATIBLE))
                                file.open(retry)
                            },
                        ) { bytes ->
                            state = ChipState.Uploading(bytes)
                        }
                    when (result) {
                        is SessionResult.Success -> {
                            state = ChipState.Ready(result.value)
                            file.release()
                            source = null
                        }
                        is SessionResult.Failure -> state = ChipState.Failed(result.message)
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

internal data class AttachmentTarget(
    val input: MessageInput,
    val connection: Connected,
    val location: SuggestionTarget,
    val agent: Agent,
    val draft: Draft,
    val revision: Int,
)
