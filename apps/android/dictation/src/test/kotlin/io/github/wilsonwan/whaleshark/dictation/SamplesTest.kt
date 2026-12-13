package io.github.wilsonwan.whaleshark.dictation

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.roundToInt
import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Test

class SamplesTest {
    private fun chunks(rate: Int, input: ShortArray, block: Int): List<ShortArray> {
        val output = mutableListOf<ShortArray>()
        val samples = Samples(rate, output::add)
        for (i in input.indices step block) {
            val part = input.copyOfRange(i, minOf(i + block, input.size))
            assertTrue(samples.accept(part, part.size))
        }
        samples.finish()
        return output
    }

    private fun resample(rate: Int, input: ShortArray, block: Int = 127) =
        chunks(rate, input, block).flatMap { it.asList() }.toShortArray()

    @Test
    fun chunkBoundariesAndFinalFlush() {
        for (size in listOf(0, 1, 3199, 3200, 3201, 6400, 6401)) {
            val input = ShortArray(size) { (it - 3200).toShort() }
            val result = chunks(16000, input, 113)
            assertEquals((size + 3199) / 3200, result.size)
            result.forEachIndexed { index, chunk ->
                assertEquals(minOf(3200, size - index * 3200), chunk.size)
            }
            assertArrayEquals(input, result.flatMap { it.asList() }.toShortArray())
        }
    }

    private fun sine(rate: Int, hz: Int) =
        ShortArray(rate) { (16000 * sin(2 * PI * hz * it / rate)).roundToInt().toShort() }

    @Test
    fun oneSecondAtEitherRateRetainsOneKilohertzAcrossReads() {
        val reference = sine(16000, 1000)
        val middle = 4000 until 12000
        for (rate in listOf(44100, 48000)) {
            val input = sine(rate, 1000)
            val output = resample(rate, input)
            assertEquals(16000, output.size)
            assertArrayEquals(resample(rate, input, rate), output)
            val projection = middle.sumOf { output[it].toDouble() * reference[it] }
            val power = middle.sumOf { reference[it].toDouble() * reference[it] }
            assertTrue(abs(20 * log10(projection / power)) <= 1.0)
            assertTrue(middle.all { abs(output[it] - reference[it]) < 100 })
        }
    }

    @Test
    fun attenuatesAboveNyquistByAtLeastFortyDecibels() {
        val output = resample(48000, sine(48000, 10000))
        assertEquals(16000, output.size)
        val power = output.sumOf { it.toDouble() * it } / output.size
        assertTrue(10 * log10(power / (16000.0 * 16000 / 2)) <= -40)
    }

    @Test
    fun shortRecordingIncludingFilterEdges() {
        val period =
            shortArrayOf(
                4000,
                5262,
                5176,
                4592,
                4536,
                5774,
                8485,
                12172,
                15856,
                18478,
                19319,
                18298,
                16000,
                13428,
                11591,
                11087,
                11856,
                13216,
                14142,
                13706,
                11464,
                7654,
                3106,
                -1085,
                -4000,
                -5262,
                -5176,
                -4592,
                -4536,
                -5774,
                -8485,
                -12172,
                -15856,
                -18478,
                -19319,
                -18298,
                -16000,
                -13428,
                -11591,
                -11087,
                -11856,
                -13216,
                -14142,
                -13706,
                -11464,
                -7654,
                -3106,
                1085,
            )
        val expected =
            shortArrayOf(
                3263,
                4878,
                8372,
                18498,
                16026,
                11044,
                14182,
                7625,
                -3983,
                -4599,
                -8483,
                -18478,
                -16000,
                -11086,
                -14142,
                -7654,
                4000,
                4592,
                8485,
                18478,
                16000,
                11085,
                14146,
                7644,
                -3980,
                -4623,
                -8447,
                -18510,
                -15996,
                -11024,
                -14331,
                -7188,
            )
        val output = resample(48000, period + period, 7)
        assertEquals(expected.size, output.size)
        for (i in expected.indices) assertTrue("sample $i", abs(output[i] - expected[i]) <= 1)
    }

    @Test
    fun fullScaleSaturatesInsteadOfWrapping() {
        for (rate in listOf(44100, 48000)) {
            for (value in listOf(Short.MIN_VALUE, Short.MAX_VALUE)) {
                val output = resample(rate, ShortArray(960) { value })
                assertTrue(output.all { (it < 0) == (value < 0) })
                assertTrue(value in output)
            }
        }
    }
}
