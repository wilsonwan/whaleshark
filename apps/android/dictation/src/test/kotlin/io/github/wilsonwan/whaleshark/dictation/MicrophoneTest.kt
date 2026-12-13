package io.github.wilsonwan.whaleshark.dictation

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class MicrophoneTest {
    private class Source(
        val initialized: Boolean = true,
        override val silenced: Boolean = false,
        val count: Int = 96,
    ) : PcmSource {
        var reads = 0
        var released = 0
        val waiting = CountDownLatch(1)
        val stopped = CountDownLatch(1)
        val closed = CountDownLatch(1)

        override fun start() {
            check(initialized)
        }

        override fun read(buffer: ShortArray): Int {
            if (++reads == 1) {
                buffer.fill(1000)
                return count
            }
            waiting.countDown()
            check(stopped.await(10, TimeUnit.SECONDS))
            return -1
        }

        override fun stop() = stopped.countDown()

        override fun close() {
            released++
            closed.countDown()
        }
    }

    @Test
    fun releasesFailedRatesAndFlushesOnCloseBeforeItReturns() {
        val rates = listOf(16000, 48000, 44100)
        for (supported in rates) {
            val attempts = mutableMapOf<Int, Source>()
            val microphone = PcmMicrophone { rate ->
                Source(initialized = rate == supported).also { attempts[rate] = it }
            }
            val chunks = mutableListOf<ShortArray>()
            var failure = false
            val capture = microphone.start(chunks::add) { failure = true }
            try {
                assertEquals(rates.take(rates.indexOf(supported) + 1), attempts.keys.toList())
                val source = attempts.getValue(supported)
                assertTrue(source.waiting.await(10, TimeUnit.SECONDS))
                assertTrue(chunks.isEmpty())
                assertEquals(0, source.released)
            } finally {
                capture.close()
            }
            assertFalse(failure)
            assertEquals(96 * 16000 / supported, chunks.single().size)
            assertTrue(chunks.single().all { it > 0 })
            assertTrue(attempts.values.all { it.released == 1 })
            capture.close()
            assertEquals(1, chunks.size)
            assertTrue(attempts.values.all { it.released == 1 })
        }
    }

    @Test
    fun allAttemptsUnavailableOrPermissionGone() {
        val attempts = mutableListOf<Source>()
        val unavailable = PcmMicrophone { Source(initialized = false).also(attempts::add) }
        assertThrows(IllegalStateException::class.java) { unavailable.start({ true }, {}) }
        assertEquals(3, attempts.size)
        assertTrue(attempts.all { it.released == 1 })

        var tries = 0
        val refused = PcmMicrophone {
            tries++
            throw SecurityException()
        }
        assertThrows(SecurityException::class.java) { refused.start({ true }, {}) }
        assertEquals(1, tries)
    }

    @Test
    fun failedOrSilencedCaptureReleasesWithoutDeliveringSamples() {
        for (source in listOf(Source(silenced = true), Source(count = -6), Source(count = 0))) {
            var failures = 0
            val chunks = mutableListOf<ShortArray>()
            PcmMicrophone { source }
                .start(chunks::add) { failures++ }
                .use {
                    assertTrue(source.closed.await(10, TimeUnit.SECONDS))
                }
            assertEquals(1, failures)
            assertEquals(1, source.reads)
            assertEquals(1, source.released)
            assertTrue(chunks.isEmpty())
        }
    }

    @Test
    fun refusingAChunkReleasesWithoutAnotherReadOrFlush() {
        val source =
            object : PcmSource {
                var reads = 0
                val closed = CountDownLatch(1)

                override fun start() = Unit

                override val silenced = false

                override fun read(buffer: ShortArray): Int {
                    check(++reads <= 11)
                    return buffer.size
                }

                override fun stop() = Unit

                override fun close() = closed.countDown()
            }
        var chunks = 0
        var failure = false
        PcmMicrophone { source }
            .start({
                chunks++
                false
            }) {
                failure = true
            }
            .use {
                assertTrue(source.closed.await(10, TimeUnit.SECONDS))
            }
        assertFalse(failure)
        assertEquals(1, chunks)
        assertEquals(10, source.reads)
    }
}
