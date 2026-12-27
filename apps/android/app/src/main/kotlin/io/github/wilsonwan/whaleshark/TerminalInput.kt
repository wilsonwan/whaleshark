package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.MAX_TERMINAL_INPUT_BYTES
import io.github.wilsonwan.whaleshark.protocol.utf8Length
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The bytes of a paste, and of all that waits to be sent, as on the desktop. */
internal const val MOST_INPUT = 1024 * 1024

private const val BUSY_TRIES = 3
private val busyWait = 100.milliseconds

internal fun utf8Size(text: String): Int {
    var bytes = 0
    text.codePoints().forEach { bytes += utf8Length(it) }
    return bytes
}

/** Sends what is typed in order, one call at a time. */
internal class TerminalInput(
    private val scope: CoroutineScope,
    private val send: suspend (String) -> SessionResult<Unit>,
    private val report: (Failure) -> Unit,
) {
    private val waiting = StringBuilder()
    private var bytes = 0
    var sending: Job? = null
        private set

    fun push(text: String) {
        val size = utf8Size(text)
        if (size > MOST_INPUT + BRACKETS - bytes)
            return report(Failure("Too much input is waiting for the terminal."))
        waiting.append(text)
        bytes += size
        if (sending == null) sending = scope.launch { sendAll() }
    }

    fun stop() {
        drop()
        sending?.cancel()
        sending = null
    }

    private fun drop() {
        waiting.clear()
        bytes = 0
    }

    private suspend fun sendAll() {
        while (waiting.isNotEmpty()) {
            val failure = sendPiece(nextPiece()) ?: continue
            drop()
            report(failure)
        }
        sending = null
    }

    private fun nextPiece(): String {
        var end = 0
        var size = 0
        while (end < waiting.length) {
            val point = waiting.codePointAt(end)
            if (size + utf8Length(point) > MAX_TERMINAL_INPUT_BYTES) break
            size += utf8Length(point)
            end += Character.charCount(point)
        }
        return waiting.substring(0, end).also {
            waiting.delete(0, end)
            bytes -= size
        }
    }

    private suspend fun sendPiece(piece: String): Failure? {
        repeat(BUSY_TRIES + 1) { attempt ->
            val failure = send(piece) as? Failure ?: return null
            if (failure.code != "terminal_busy") return failure
            if (attempt < BUSY_TRIES) delay(busyWait * (1 shl attempt))
        }
        return Failure("The terminal is not reading input")
    }
}

/** What a terminal puts around a paste for a program that asked for it. */
private const val BRACKETS = 12
