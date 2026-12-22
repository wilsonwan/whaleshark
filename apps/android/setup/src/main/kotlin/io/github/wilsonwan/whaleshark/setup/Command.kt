package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.CommandResult
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.SetupResult
import kotlin.time.Duration

sealed interface RunResult<out T> {
    data class Success<T>(val value: T) : RunResult<T>

    data class Refused(val step: Step) : RunResult<Nothing>

    class Failure
    internal constructor(
        val step: Step,
        message: String,
        val exit: Int? = null,
        val launched: Boolean = exit != null,
        val unknown: Boolean = false,
        val targetLost: Boolean = false,
        val reason: NeedsPersonReason? = null,
        val change: Rollback? = null,
    ) : RunResult<Nothing> {
        val message = display(message)
    }
}

internal fun interface Channel {
    suspend fun run(
        input: ByteArray,
        limit: Duration,
        checkLaunch: () -> Unit,
        stdout: suspend (ByteArray) -> Unit,
        stderr: suspend (ByteArray) -> Unit,
    ): CommandResult
}

private const val EXCESS = "The computer printed more than 64 KiB before setup."

internal suspend fun <T> Channel.execute(
    operation: Operation,
    input: ByteArray,
    checkLaunch: () -> Unit,
    progress: (Step) -> Unit,
    read: (Output, Int) -> RunResult<T>,
): RunResult<T> {
    val output = Output(operation, progress)
    progress(operation.first)
    val result = run(input, operation.limit, checkLaunch, output::read, { output.stderr.read(it) })
    val step = output.step
    fun interrupted(launched: Boolean, reason: String = "", exit: Int? = null): RunResult.Failure {
        val text =
            when {
                !launched -> "${step.label} could not start."
                step == Step.PROBE || step == Step.PREVIEW ->
                    "The check was cut off before it finished."
                else -> "The setup was cut off, so it may or may not be done."
            }
        val next = if (launched) "Press Check again." else ""
        return RunResult.Failure(
            step,
            listOf(text, reason, next).filter(String::isNotEmpty).joinToString(" "),
            exit,
            launched,
            unknown = launched,
        )
    }
    return when (result) {
        is CommandResult.Exited ->
            when {
                result.status == 255 -> interrupted(true, "The connection closed.", 255)
                output.stdout.excess || output.stderr.excess ->
                    interrupted(true, EXCESS, result.status)
                !output.stdout.marked -> interrupted(true, exit = result.status)
                else -> read(output, result.status)
            }
        is SetupResult.TargetLost ->
            RunResult.Failure(
                step,
                "The computer changed. Check again.",
                targetLost = true,
                reason = result.reason,
            )
        is CommandResult.TimedOut -> interrupted(result.launched, "The command timed out.")
        is CommandResult.Interrupted -> interrupted(result.launched)
        is CommandResult.Rejected ->
            when {
                result.reason is ExcessPreamble -> interrupted(result.launched, EXCESS)
                result.reason is DuplicateMarker ->
                    interrupted(result.launched, "Invalid setup output.")
                !result.launched -> RunResult.Refused(step)
                else -> interrupted(true, "Could not read the setup result.")
            }
        CommandResult.Closed,
        CommandResult.Busy,
        CommandResult.Invalid,
        CommandResult.CouldNotStart,
        is CommandResult.StoreFailed -> interrupted(false)
    }
}

internal fun Output.failure(code: Int, reason: String) =
    RunResult.Failure(failedStep, diagnostic(code, reason), code)
