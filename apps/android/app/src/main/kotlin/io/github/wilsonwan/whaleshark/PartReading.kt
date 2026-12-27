package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MAX_BUILD_PART_BYTES
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.job

private const val FIRST_PART = 128 * 1024
private const val SMALLEST_PART = 16 * 1024
private val quickPart = 300.milliseconds
private val slowPart = 1.seconds
private val pause = 1.seconds
private const val MOST_TRIES = 5

/**
 * How much to ask for after a part of [length] bytes that [took] so long. A message of the
 * conversation waits for the part before it, so a part stays short.
 */
internal fun nextPart(length: Int, took: Duration): Int =
    when {
        took < quickPart -> minOf(length * 2, MAX_BUILD_PART_BYTES)
        took > slowPart -> maxOf(length / 2, SMALLEST_PART)
        else -> length
    }

/**
 * Reads a file of [size] bytes from the offset [from] on, and gives each part to [take]. It goes on
 * after a lost connection. Gives why it stopped, or null at the end of the file.
 */
internal suspend fun MachineSessions.readParts(
    size: Long,
    from: Long = 0,
    clock: TimeSource = TimeSource.Monotonic,
    read: suspend (Connected, offset: Long, length: Int) -> SessionResult<ByteArray>,
    progress: (received: Long, moving: Boolean) -> Unit,
    take: (ByteArray) -> Unit,
): String? {
    val reader = currentCoroutineContext().job
    val retired = scope.coroutineContext.job.invokeOnCompletion { reader.cancel() }
    try {
        var received = from
        var length = FIRST_PART
        var tries = 0
        while (received < size) {
            val connected =
                link.state
                    .onEach { progress(received, it is Connected) }
                    .filterIsInstance<Connected>()
                    .first()
            val began = clock.markNow()
            when (val part = read(connected, received, length)) {
                is SessionResult.Failure -> {
                    if (part.code != null || ++tries == MOST_TRIES) return part.message
                    if (connection != null) delay(pause)
                }
                is SessionResult.Success -> {
                    if (part.value.isEmpty()) return "The file ended too early."
                    tries = 0
                    take(part.value)
                    received += part.value.size
                    length = nextPart(length, began.elapsedNow())
                }
            }
        }
        return null
    } finally {
        retired.dispose()
    }
}
