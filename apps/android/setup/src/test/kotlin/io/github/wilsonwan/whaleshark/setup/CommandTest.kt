package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.CommandResult
import io.github.wilsonwan.whaleshark.connection.SetupResult
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.*
import org.junit.Test

class CommandTest {
    @Test
    fun deadlinesApplyToTheWholeExchange() = runTest {
        val deadlines =
            mapOf(
                Operation.PROBE to 20,
                Operation.STAGE to 900,
                Operation.INSTALL to 180,
                Operation.PREVIEW to 30,
                Operation.ROLLBACK to 120,
                Operation.LINGER to 20,
            )
        for ((operation, seconds) in deadlines) {
            for (launched in listOf(false, true)) {
                var checked = false
                val channel = Channel { _, limit, check, stdout, _ ->
                    assertEquals(seconds.seconds, limit)
                    withTimeoutOrNull(limit) {
                        if (launched) {
                            check()
                            stdout(MARKER.encodeToByteArray())
                        }
                        awaitCancellation()
                    } ?: CommandResult.TimedOut(launched)
                }
                val result =
                    channel.execute<Unit>(operation, byteArrayOf(), { checked = true }, {}) { _, _
                        ->
                        error("timeout")
                    } as RunResult.Failure
                assertEquals(launched, checked)
                assertEquals(launched, result.launched)
                assertEquals(launched, result.unknown)
                assertTrue(result.message.contains(if (launched) "unknown" else "could not start"))
                assertEquals(operation.first, result.step)
            }
        }
    }

    @Test
    fun incompletePreambleOnEitherStreamStillHasABound() = runTest {
        for (error in listOf(true, false)) {
            val channel = Channel { _, _, _, out, err ->
                if (error) out(MARKER.encodeToByteArray())
                val read = if (error) err else out
                repeat(4) { read(ByteArray(16383) + 10.toByte()) }
                read("WHALE".encodeToByteArray())
                CommandResult.Exited(0)
            }
            val result =
                channel.execute<Unit>(Operation.PROBE, byteArrayOf(), {}, {}) { _, _ ->
                    error("excess")
                } as RunResult.Failure
            assertTrue(result.message.contains("64 KiB"))
        }
    }

    @Test
    fun commandFailuresPreserveLaunchAndOutcomeFlags() = runTest {
        suspend fun execute(result: CommandResult): RunResult<Unit> {
            val channel = Channel { _, _, _, stdout, _ ->
                stdout(MARKER.encodeToByteArray())
                result
            }
            return channel.execute(Operation.PROBE, byteArrayOf(), {}, {}) { output, code ->
                output.failure(code, "probe failed")
            }
        }
        suspend fun checkFlags(result: CommandResult, launched: Boolean, unknown: Boolean) {
            val failure = execute(result).failure()
            assertEquals(result.toString(), launched, failure.launched)
            assertEquals(result.toString(), unknown, failure.unknown)
        }
        checkFlags(CommandResult.Exited(2), true, false)
        checkFlags(CommandResult.Exited(255), true, true)
        for (result in
            listOf(
                CommandResult.Invalid,
                CommandResult.Busy,
                CommandResult.Closed,
                CommandResult.CouldNotStart,
                CommandResult.StoreFailed(AttachResult.Failed("unavailable")),
                SetupResult.TargetLost(),
            )) {
            checkFlags(result, false, false)
        }
        for (launched in listOf(false, true)) {
            checkFlags(CommandResult.Interrupted(launched), launched, launched)
            checkFlags(CommandResult.TimedOut(launched), launched, launched)
            checkFlags(CommandResult.Rejected(ExcessPreamble(), launched), launched, launched)
            checkFlags(CommandResult.Rejected(DuplicateMarker(), launched), launched, launched)
        }
        checkFlags(CommandResult.Rejected(IllegalStateException(), true), true, true)
        assertEquals(
            RunResult.Refused(Step.PROBE),
            execute(CommandResult.Rejected(IllegalStateException(), false)),
        )
    }
}
