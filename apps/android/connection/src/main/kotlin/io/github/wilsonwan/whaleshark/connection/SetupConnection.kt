package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val MAX_INPUT = 16 * 1024
private const val MAX_SLICE = 16 * 1024
private val MAX_TIME = 15.minutes

sealed interface SetupResult<out T> {
    data class Completed<T>(val value: T) : SetupResult<T>

    data object Busy : SetupResult<Nothing>

    data class Failed(val failure: AttachResult.Failure, val unreachableMessage: String?) :
        SetupResult<Nothing>

    data class TargetLost(val reason: NeedsPersonReason? = null) :
        SetupResult<Nothing>, CommandResult
}

sealed interface CommandResult {
    data class Exited(val status: Int) : CommandResult

    data object Invalid : CommandResult

    data object Busy : CommandResult

    data object Closed : CommandResult

    data object CouldNotStart : CommandResult

    data class StoreFailed(val failure: AttachResult.Failed) : CommandResult

    data class TimedOut(val launched: Boolean) : CommandResult

    data class Interrupted(val launched: Boolean) : CommandResult

    class Rejected(val reason: Exception, val launched: Boolean) : CommandResult
}

class SetupConnection
internal constructor(
    private val connection: SshConnection,
    private val hosts: KnownHosts,
    val target: VerifiedTarget,
    val changedHostKeys: List<NeedsPersonReason.HostKeyChanged>,
    private val owner: Job,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val permitted: () -> Boolean,
) {
    private var running: Job? = null
    private var closed = false

    /**
     * Sends up to 16 KiB to a fresh `sh -s` channel. [limit] covers the whole exchange and must be
     * positive and at most 15 minutes. Each stream delivers at most 16 KiB at a time, in order. The
     * two consumers can run concurrently. Throw an exception in a callback to reject the command.
     * [checkLaunch] must return immediately and must not change pins.
     *
     * Only [CommandResult.Exited] and [CommandResult.Invalid] allow another command. A busy call
     * leaves the running one alone. Cancellation after launch cannot undo a remote command.
     */
    suspend fun run(
        input: ByteArray,
        limit: Duration,
        checkLaunch: () -> Unit,
        stdout: suspend (ByteArray) -> Unit,
        stderr: suspend (ByteArray) -> Unit,
    ): CommandResult = coroutineScope {
        ensureActive()
        synchronized(this@SetupConnection) {
            if (closed || !owner.isActive) return@coroutineScope CommandResult.Closed
            if (running != null) return@coroutineScope CommandResult.Busy
            if (input.size > MAX_INPUT || !limit.isPositive() || limit > MAX_TIME) {
                return@coroutineScope CommandResult.Invalid
            }
            running = coroutineContext.job
        }
        var reusable = false
        try {
            val command = Command(input.copyOf(), checkLaunch, stdout, stderr)
            val result = command.execute(limit)
            reusable = result is CommandResult.Exited
            result
        } finally {
            if (!reusable) {
                connection.abort()
                close()
            }
            synchronized(this@SetupConnection) { running = null }
        }
    }

    internal suspend fun close() {
        val caller = currentCoroutineContext().job
        val active: Job?
        val disconnect: Boolean
        synchronized(this) {
            active = running
            disconnect = !closed
            closed = true
        }
        withContext(NonCancellable) {
            if (active !== caller) active?.cancelAndJoin()
            if (disconnect) connection.close()
        }
    }

    private inner class Command(
        private val input: ByteArray,
        private val checkLaunch: () -> Unit,
        private val stdout: suspend (ByteArray) -> Unit,
        private val stderr: suspend (ByteArray) -> Unit,
    ) {
        @Volatile private var launched = false
        private var channel: SshCommand? = null

        suspend fun execute(limit: Duration): CommandResult {
            try {
                return withTimeoutOrNull(limit) {
                    connection.abortOnCancellation {
                        val opened =
                            connection.run("sh -s")
                                ?: return@abortOnCancellation CommandResult.CouldNotStart
                        channel = opened
                        val out = drain(opened.stdout, stdout)
                        val err = drain(opened.stderr, stderr)
                        val status = async { opened.exitStatus() ?: throw IOException() }
                        sendInput(opened)
                        val code = status.await()
                        out.await()
                        err.await()
                        opened.awaitClose()
                        CommandResult.Exited(code)
                    }
                } ?: CommandResult.TimedOut(launched)
            } catch (e: Rejection) {
                return CommandResult.Rejected(e.reason, launched)
            } catch (e: Stopped) {
                return e.result
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                return if (channel == null) CommandResult.CouldNotStart
                else CommandResult.Interrupted(launched)
            } finally {
                channel?.release()
            }
        }

        private suspend fun sendInput(opened: SshCommand) =
            withContext(io) {
                val context = coroutineContext
                try {
                    hosts.withPin(target) { pin ->
                        context.ensureActive()
                        owner.ensureActive()
                        if (!permitted()) throw Stopped(SetupResult.TargetLost())
                        if (pin != target.key) {
                            throw Stopped(
                                SetupResult.TargetLost(pinMismatch(target.address, target.key, pin))
                            )
                        }
                        callback { checkLaunch() }
                        context.ensureActive()
                        owner.ensureActive()
                        launched = true
                    }
                } catch (_: IOException) {
                    throw Stopped(CommandResult.StoreFailed(hostStoreFailure()))
                }
                if (input.isNotEmpty()) opened.write(input)
                ensureActive()
                opened.finishInput()
            }

        private fun CoroutineScope.drain(
            source: ReceiveChannel<ByteArray>,
            consume: suspend (ByteArray) -> Unit,
        ) = async {
            try {
                for (bytes in source) {
                    var start = 0
                    while (start < bytes.size) {
                        ensureActive()
                        val end = start + minOf(MAX_SLICE, bytes.size - start)
                        callback { consume(bytes.copyOfRange(start, end)) }
                        start = end
                    }
                }
            } catch (e: CancellationException) {
                this@drain.cancel(e)
                throw e
            }
        }

        private inline fun callback(call: () -> Unit) {
            try {
                call()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                throw Rejection(e)
            }
        }
    }
}

private class Rejection(val reason: Exception) : Exception()

private class Stopped(val result: CommandResult) : Exception()
