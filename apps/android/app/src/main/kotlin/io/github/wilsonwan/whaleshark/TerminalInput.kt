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

private const val PASTE_START = "\u001b[200~"
private const val PASTE_END = "\u001b[201~"
private val brackets = PASTE_START.length + PASTE_END.length
internal const val INPUT_FULL = "Too much input is waiting for the terminal."

internal fun utf8Size(text: String): Int {
    var bytes = 0
    text.codePoints().forEach { bytes += utf8Length(it) }
    return bytes
}

/** The emulator may return a paste in several keyboard callbacks, with or without brackets. */
internal class TerminalPaste(text: String) {
    private val plain = text.encodeToByteArray()
    private var expected = plain
    private var at = 0

    val size = plain.size

    val result: String?
        get() = if (at == expected.size) expected.decodeToString() else null

    /** A key queued before the paste may look like its first few bytes, particularly Escape. */
    fun take(part: ByteArray, key: (String) -> Unit): Boolean {
        if (consume(part)) return true
        if (at == 0) return false
        key(expected.decodeToString(endIndex = at))
        at = 0
        expected = plain
        return consume(part)
    }

    private fun consume(part: ByteArray): Boolean {
        val bytes =
            if (at == 0 && part.firstOrNull() == PASTE_START.first().code.toByte())
                PASTE_START.encodeToByteArray() + expected + PASTE_END.encodeToByteArray()
            else expected
        if (part.size > bytes.size - at || part.indices.any { part[it] != bytes[at + it] })
            return false
        expected = bytes
        at += part.size
        return true
    }
}

/** A phone keyboard can commit a paste as a single key, using either kind of line break. */
internal fun String.keyboardPaste(): String? {
    if ('\r' !in this && '\n' !in this) return null
    if (all { it.isISOControl() }) return null
    return removeSurrounding(PASTE_START, PASTE_END)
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
        if (size > MOST_INPUT + brackets - bytes) return report(Failure(INPUT_FULL))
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
