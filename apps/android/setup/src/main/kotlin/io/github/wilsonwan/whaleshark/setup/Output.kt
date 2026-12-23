package io.github.wilsonwan.whaleshark.setup

import java.nio.charset.CharacterCodingException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

enum class Step(val label: String) {
    PROBE("probe"),
    SPACE("space"),
    DOWNLOAD("download"),
    VERIFY("verify"),
    UNPACK("unpack"),
    INSTALL("install"),
    CLEANUP("cleanup"),
    PREVIEW("rollbackPreview"),
    ROLLBACK("rollback"),
    LINGER("enableLinger"),
    HAND_OVER("handOver"),
    UPDATE("update"),
}

internal enum class Operation(val first: Step, val limit: Duration, val capacity: Int) {
    PROBE(Step.PROBE, 20.seconds, 65536),
    STAGE(Step.SPACE, 15.minutes, 65536),
    INSTALL(Step.INSTALL, 3.minutes, 65536),
    PREVIEW(Step.PREVIEW, 30.seconds, 4096),
    ROLLBACK(Step.ROLLBACK, 2.minutes, 4096),
    LINGER(Step.LINGER, 20.seconds, 4096),
    HAND_OVER(Step.HAND_OVER, 60.seconds, 4096),
    CANCEL_UPDATE(Step.UPDATE, 30.seconds, 4096),
    HURRY_UPDATE(Step.UPDATE, 20.seconds, 4096),
}

private val marker = "WHALESHARK-SETUP".encodeToByteArray()
private const val PREAMBLE_LIMIT = 65536
internal const val MESSAGE_LIMIT = 4000

internal class ExcessPreamble : Exception()

internal class DuplicateMarker : Exception()

internal class Stream(private val capacity: Int) {
    private val tail = ByteArray(capacity)
    private var size = 0
    private var next = 0
    private var seen = 0
    private var lineMatch = 0
    var marked = false
        private set

    val excess
        get() = !marked && seen > PREAMBLE_LIMIT

    var truncated = false
        private set

    fun read(chunk: ByteArray): Int {
        var start = 0
        for (byte in chunk) {
            if (!marked) {
                seen++
                start++
            }
            if (byte == 10.toByte()) {
                if (lineMatch == marker.size) {
                    if (marked) throw DuplicateMarker()
                    marked = true
                }
                lineMatch = 0
            } else if (lineMatch >= 0) {
                lineMatch = if (marker.getOrNull(lineMatch) == byte) lineMatch + 1 else -1
            }
            if (!marked && seen - maxOf(lineMatch, 0) > PREAMBLE_LIMIT) throw ExcessPreamble()
        }
        val count = chunk.size - start
        if (count == 0) return start
        if (size + count > capacity) truncated = true
        size = minOf(size + count, capacity)
        if (count >= capacity) {
            chunk.copyInto(tail, 0, chunk.size - capacity)
            next = 0
        } else {
            val split = minOf(chunk.size, start + capacity - next)
            chunk.copyInto(tail, next, start, split)
            chunk.copyInto(tail, 0, split)
            next = (next + count) % capacity
        }
        return start
    }

    fun bytes(): ByteArray =
        if (size < capacity) tail.copyOf(size) else tail.copyOfRange(next, size) + tail.copyOf(next)

    fun text() = bytes().decodeToString()
}

private val steps =
    listOf(Step.SPACE, Step.DOWNLOAD, Step.VERIFY, Step.UNPACK, Step.INSTALL, Step.CLEANUP)
        .associateBy { "STEP ${it.label}" }

internal class Output(private val operation: Operation, private val progress: (Step) -> Unit) {
    val stdout = Stream(operation.capacity)
    val stderr = Stream(minOf(16384, operation.capacity))
    var step = operation.first
        private set

    private var beforeCleanup: Step? = null
    val failedStep
        get() = beforeCleanup ?: step

    private val line = ByteArray(4104)
    private var length = 0
    private var staged = false
    val completeStage
        get() = staged && length == 0

    fun read(chunk: ByteArray) {
        val start = stdout.read(chunk)
        if (operation != Operation.STAGE && operation != Operation.INSTALL) return
        for (i in start until chunk.size) {
            val byte = chunk[i]
            if (byte == 10.toByte()) {
                completeLine()
                length = 0
            } else if (length < line.size) line[length++] = byte
        }
    }

    private fun completeLine() {
        staged = false
        if (length == line.size) return
        val text =
            try {
                line.decodeToString(0, length, throwOnInvalidSequence = true)
            } catch (_: CharacterCodingException) {
                return
            }
        staged = text.startsWith("STAGED /") && text.none { it.isISOControl() }
        val next = steps[text] ?: return
        if (next == step) return
        if (next == Step.CLEANUP) beforeCleanup = step
        step = next
        progress(next)
    }

    fun diagnostic(code: Int, reason: String): String {
        val heading =
            plainText("${failedStep.label} failed (exit $code). $reason").take(MESSAGE_LIMIT)
        val combined = stdout.bytes() + 10.toByte() + stderr.bytes()
        val text = combined.decodeToString(maxOf(0, combined.size - 65536))
        val tail = plainText(text).trimEnd().split('\n').takeLast(20).joinToString("\n")
        return (heading + "\n" + tail.takeLast(maxOf(0, MESSAGE_LIMIT - heading.length - 1)))
            .trimEnd()
    }
}

internal fun plainText(text: String) = buildString {
    for (c in text) {
        when {
            c == '\n' -> append(c)
            c.isISOControl() -> append('?')
            c == '\u061c' ||
                c in '\u200b'..'\u200f' ||
                c in '\u202a'..'\u202e' ||
                c in '\u2060'..'\u2064' ||
                c in '\u2066'..'\u2069' ||
                c == '\ufeff' ->
                append("[U+" + c.code.toString(16).uppercase().padStart(4, '0') + "]")
            else -> append(c)
        }
    }
}

internal fun display(text: String) = plainText(text).take(MESSAGE_LIMIT)
