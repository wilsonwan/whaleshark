package io.github.wilsonwan.whaleshark.dictation

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits.DICTATION_SAMPLE_RATE
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

const val CHUNK_SAMPLES = DICTATION_SAMPLE_RATE / 5

internal class Samples(rate: Int, private val chunk: (ShortArray) -> Boolean) {
    private var buffer = ShortArray(CHUNK_SAMPLES)
    private var used = 0
    private val filter = if (rate == DICTATION_SAMPLE_RATE) null else Resampler(rate, ::append)

    private fun append(value: Short): Boolean {
        buffer[used++] = value
        if (used < buffer.size) return true
        if (!chunk(buffer)) return false
        buffer = ShortArray(CHUNK_SAMPLES)
        used = 0
        return true
    }

    fun accept(input: ShortArray, count: Int): Boolean {
        for (index in 0 until count) {
            val sample = input[index]
            if (!(filter?.accept(sample) ?: append(sample))) return false
        }
        return true
    }

    fun finish() {
        if (filter?.finish() != false && used > 0 && chunk(buffer.copyOf(used))) used = 0
    }
}

private const val RADIUS = 40
private const val TAPS = RADIUS * 2 + 1

// Both fallback rates and the output rate are multiples of 100 Hz. A tick is 1/160th
// of an input sample, so even the 44.1 kHz positions stay exact between reads.
private const val TICKS = DICTATION_SAMPLE_RATE / 100

private class Resampler(rate: Int, private val emit: (Short) -> Boolean) {
    private val step = rate / 100
    private val phases =
        Array(if (rate == 48000) 1 else TICKS) { phase ->
            val cutoff = 7200.0 / rate
            val taps =
                DoubleArray(TAPS) { index ->
                    val x = index - RADIUS - phase.toDouble() / TICKS
                    val sinc = if (x == 0.0) 2 * cutoff else sin(2 * PI * cutoff * x) / (PI * x)
                    val angle = PI * (index - RADIUS) / RADIUS
                    val blackman = 0.42 + 0.5 * cos(angle) + 0.08 * cos(2 * angle)
                    sinc * blackman
                }
            val gain = taps.sum()
            for (i in taps.indices) taps[i] /= gain
            taps
        }
    private val window = ShortArray(TAPS)
    private var count = 0
    private var next = 0L

    fun accept(value: Short): Boolean {
        window[count++ % TAPS] = value
        if (count <= next / TICKS + RADIUS) return true
        val weights = phases[(next % TICKS).toInt()]
        var sum = 0.0
        var slot = count % TAPS
        for (weight in weights) {
            sum += weight * window[slot]
            if (++slot == TAPS) slot = 0
        }
        next += step
        return emit(
            sum.roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
        )
    }

    fun finish(): Boolean {
        val end = count.toLong() * TICKS
        while (next + step <= end) if (!accept(0)) return false
        return true
    }
}
