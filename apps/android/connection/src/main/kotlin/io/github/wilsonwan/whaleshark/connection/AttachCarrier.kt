package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.atomic.AtomicLong
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

enum class CarrierEndReason {
    /** [AttachCarrier.close] was called, or its scope was cancelled. */
    Closed,
    CommandEnded,
    /** More than [AttachLimits.unsentBytes] waited to be sent. */
    WriteQueueFull,
    NoKeepAliveAnswer,
    ConnectionLost,
}

/**
 * [message] is at most [MAX_MESSAGE_LENGTH] characters and may hold the last line of standard
 * error.
 */
data class CarrierEnd(val reason: CarrierEndReason, val message: String)

private val EXIT_STATUS_WAIT = 1.seconds

internal sealed interface StatusLine {
    data object CommandRefused : StatusLine

    class Read(val status: AttachStatus, val rest: ByteArray) : StatusLine

    data class Broken(val failure: StatusLineFailure) : StatusLine

    /** The command ended first. [lastError] is the last non-empty line of its standard error. */
    data class Ended(val exitStatus: Int?, val lastError: String?) : StatusLine
}

/**
 * The protocol's bytes over the `attach` command of one SSH connection, which it owns. It ends when
 * the command ends, when the server stops answering keep-alives, when too many bytes wait to be
 * sent, when [scope] is cancelled, and on [close]; each ends the SSH connection and everything the
 * attempt started.
 */
class AttachCarrier
internal constructor(
    scope: CoroutineScope,
    private val connection: SshConnection,
    private val command: SshCommand,
    private val name: String,
    private val limits: AttachLimits,
    private val log: (String) -> Unit,
) {
    private val job = SupervisorJob(scope.coroutineContext[Job])
    private val work = CoroutineScope(scope.coroutineContext + job)
    private val ended = CompletableDeferred<CarrierEnd>()
    private val lastErrors = TailBuffer(MAX_STDERR_BYTES)
    private val received = Channel<ByteArray>(Channel.RENDEZVOUS)
    private val unsent = Channel<ByteArray>(Channel.UNLIMITED)
    private val unsentBytes = AtomicLong()
    private val errorReader: Job

    /** The bytes after the status line, in order. Closes when the carrier ends. */
    val incoming: ReceiveChannel<ByteArray>
        get() = received

    init {
        work.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                ended.complete(CarrierEnd(CarrierEndReason.Closed, closedMessage))
                received.close()
                withContext(NonCancellable) { connection.close() }
            }
        }
        errorReader = work.launch { for (bytes in command.stderr) lastErrors.add(bytes) }
    }

    /**
     * Queues [bytes] for the command's standard input and returns at once. Passing
     * [AttachLimits.unsentBytes] of bytes not yet sent ends the carrier.
     */
    fun write(bytes: ByteArray) {
        if (ended.isCompleted) return
        if (unsentBytes.addAndGet(bytes.size.toLong()) > limits.unsentBytes) {
            end(CarrierEndReason.WriteQueueFull, "$name stopped reading what this app sends.")
            return
        }
        unsent.trySend(bytes)
    }

    /** Ends the carrier. [awaitEnd] returns once the SSH connection is closed too. */
    fun close() {
        end(CarrierEndReason.Closed, closedMessage)
    }

    /** Waits until the carrier has ended and everything it started has stopped. */
    suspend fun awaitEnd(): CarrierEnd {
        val end = ended.await()
        job.join()
        return end
    }

    /** Reads standard output up to the status line and stops there. */
    internal suspend fun readStatusLine(): StatusLine {
        val reader = StatusLineReader()
        for (bytes in command.stdout) {
            when (val progress = reader.feed(bytes)) {
                StatusLineProgress.NeedMore -> continue
                is StatusLineProgress.Line -> return StatusLine.Read(progress.status, progress.rest)
                is StatusLineProgress.Failed -> return StatusLine.Broken(progress.failure)
            }
        }
        val exitStatus = command.exitStatus()
        errorReader.join()
        return StatusLine.Ended(exitStatus, lastErrorLine())
    }

    /** Starts carrying the protocol, beginning with [rest]. */
    internal fun start(rest: ByteArray) {
        work.launch { receive(rest) }
        work.launch { send() }
        work.launch { keepAlive() }
    }

    private suspend fun receive(rest: ByteArray) {
        try {
            if (rest.isNotEmpty()) received.send(rest)
            for (bytes in command.stdout) received.send(bytes)
            val exitStatus =
                withTimeoutOrNull(EXIT_STATUS_WAIT) {
                    errorReader.join()
                    command.exitStatus()
                }
            end(
                if (exitStatus == null) CarrierEndReason.ConnectionLost
                else CarrierEndReason.CommandEnded,
                lastErrorLine() ?: "The server on $name ended the connection.",
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            end(CarrierEndReason.ConnectionLost, "The connection to $name was lost.")
        }
    }

    private suspend fun send() {
        try {
            for (bytes in unsent) {
                command.write(bytes)
                unsentBytes.addAndGet(-bytes.size.toLong())
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            end(CarrierEndReason.ConnectionLost, "The connection to $name was lost.")
        }
    }

    private suspend fun keepAlive() {
        var probe: Job? = null
        var misses = 0
        while (true) {
            limits.keepAlive.awaitNext()
            if (probe?.isActive != true) {
                misses = 0
                probe = work.launch { command.probe() }
                continue
            }
            misses++
            if (misses == limits.keepAlive.misses) {
                end(CarrierEndReason.NoKeepAliveAnswer, "$name stopped answering.")
                return
            }
        }
    }

    private fun end(reason: CarrierEndReason, message: String) {
        if (ended.complete(CarrierEnd(reason, cutMessage(message)))) {
            log("the connection ended: ${reason.name}")
            job.cancel()
        }
    }

    private fun lastErrorLine(): String? =
        lastErrors
            .text()
            .split('\n')
            .map { line -> line.trim { it.isWhitespace() || it.isISOControl() } }
            .lastOrNull { it.isNotEmpty() }
            ?.let { line -> cutMessage(serverText(line)) }

    private val closedMessage: String
        get() = "The connection to $name was closed."
}

/** The last [capacity] bytes added. */
internal class TailBuffer(private val capacity: Int) {
    private val bytes = ByteArray(capacity)
    private var size = 0
    private var start = 0

    @Synchronized
    fun add(chunk: ByteArray) {
        val kept = chunk.copyOfRange(maxOf(0, chunk.size - capacity), chunk.size)
        for (byte in kept) {
            bytes[(start + size) % capacity] = byte
            if (size < capacity) size++ else start = (start + 1) % capacity
        }
    }

    @Synchronized
    fun text(): String {
        val ordered = ByteArray(size) { bytes[(start + it) % capacity] }
        return String(ordered, Charsets.UTF_8)
    }
}
