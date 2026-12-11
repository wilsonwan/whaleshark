package io.github.wilsonwan.whaleshark.connection

import java.io.ByteArrayOutputStream

const val STATUS_LINE_PREFIX = "WHALESHARK-ATTACH "
const val MAX_BYTES_BEFORE_STATUS_LINE = 65_536
const val MAX_STATUS_LINE_BYTES = 128

private const val MAX_UNUSABLE_CODE_LENGTH = 32
private val unusableCode = Regex("[A-Z0-9_]{1,$MAX_UNUSABLE_CODE_LENGTH}")

/** What the machine says about the server, in the line `WHALESHARK-ATTACH 1 <reason>`. */
sealed interface AttachStatus {
    data object Ok : AttachStatus

    data object NotInstalled : AttachStatus

    data object NotRunning : AttachStatus

    /** [code] is kept only when it is 1 to 32 characters of `A-Z`, `0-9` and `_`. */
    data class Unusable(val code: String?) : AttachStatus

    data object Unknown : AttachStatus
}

enum class StatusLineFailure {
    TooMuchBeforeLine,
    LineTooLong,
}

sealed interface StatusLineProgress {
    data object NeedMore : StatusLineProgress

    /** [rest] is what followed the line feed in the chunk, the first bytes of the protocol. */
    class Line(val status: AttachStatus, val rest: ByteArray) : StatusLineProgress

    data class Failed(val failure: StatusLineFailure) : StatusLineProgress
}

/**
 * Reads the status line from the command's standard output, fed chunk by chunk. At most
 * [MAX_BYTES_BEFORE_STATUS_LINE] bytes may come before the line, and the line, without its line
 * feed, holds at most [MAX_STATUS_LINE_BYTES]. Each chunk is consumed in one pass; after a result
 * other than [StatusLineProgress.NeedMore] the reader takes no more chunks.
 */
class StatusLineReader {
    private var discarded = 0
    private var matched = 0
    private var skipping = false
    private var finished = false
    private val line = ByteArrayOutputStream()

    fun feed(chunk: ByteArray): StatusLineProgress {
        check(!finished) { "The status line was already read" }
        for (index in chunk.indices) {
            val byte = chunk[index]
            val result = if (matched == PREFIX.size) inLine(byte, chunk, index) else outside(byte)
            if (result != null) {
                finished = true
                return result
            }
        }
        return StatusLineProgress.NeedMore
    }

    private fun outside(byte: Byte): StatusLineProgress? {
        if (skipping) {
            skipping = byte != LINE_FEED
            return discard(1)
        }
        if (byte == PREFIX[matched]) {
            matched++
            if (matched == PREFIX.size) line.write(PREFIX)
            return null
        }
        val pending = matched
        matched = 0
        skipping = byte != LINE_FEED
        return discard(pending + 1)
    }

    private fun inLine(byte: Byte, chunk: ByteArray, index: Int): StatusLineProgress? {
        if (byte == LINE_FEED) {
            return StatusLineProgress.Line(
                parse(line.toString(Charsets.ISO_8859_1)),
                chunk.copyOfRange(index + 1, chunk.size),
            )
        }
        if (line.size() == MAX_STATUS_LINE_BYTES) {
            return StatusLineProgress.Failed(StatusLineFailure.LineTooLong)
        }
        line.write(byte.toInt())
        return null
    }

    private fun discard(count: Int): StatusLineProgress? {
        discarded += count
        return if (discarded > MAX_BYTES_BEFORE_STATUS_LINE) {
            StatusLineProgress.Failed(StatusLineFailure.TooMuchBeforeLine)
        } else {
            null
        }
    }

    private companion object {
        const val LINE_FEED = '\n'.code.toByte()
        val PREFIX = STATUS_LINE_PREFIX.toByteArray(Charsets.US_ASCII)
    }
}

private fun parse(line: String): AttachStatus {
    val rest = line.removePrefix(STATUS_LINE_PREFIX)
    if (!rest.startsWith("1 ")) return AttachStatus.Unknown
    val reason = rest.substring(2)
    return when {
        reason == "ok" -> AttachStatus.Ok
        reason == "not-installed" -> AttachStatus.NotInstalled
        reason == "not-running" -> AttachStatus.NotRunning
        reason.startsWith("unusable ") ->
            AttachStatus.Unusable(reason.removePrefix("unusable ").takeIf(unusableCode::matches))
        else -> AttachStatus.Unknown
    }
}
