package io.github.wilsonwan.whaleshark.dictation

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits.DICTATION_SAMPLE_RATE

fun interface Microphone {
    /**
     * Callbacks run on the capture thread. Returning false stops without flushing. Close waits for
     * release.
     */
    fun start(chunk: (ShortArray) -> Boolean, failed: () -> Unit): AutoCloseable
}

interface PcmSource : AutoCloseable {
    fun start()

    val silenced: Boolean

    fun read(buffer: ShortArray): Int

    fun stop()
}

class PcmMicrophone(private val open: (Int) -> PcmSource) : Microphone {
    override fun start(chunk: (ShortArray) -> Boolean, failed: () -> Unit): AutoCloseable {
        for (rate in listOf(DICTATION_SAMPLE_RATE, 48000, 44100)) {
            try {
                val source = open(rate)
                try {
                    source.start()
                    return Capture(source, rate, chunk, failed)
                } catch (e: RuntimeException) {
                    source.close()
                    throw e
                }
            } catch (e: SecurityException) {
                throw e
            } catch (_: RuntimeException) {
                continue
            }
        }
        error("Microphone unavailable")
    }
}

private class Capture(
    private val source: PcmSource,
    rate: Int,
    chunk: (ShortArray) -> Boolean,
    failed: () -> Unit,
) : AutoCloseable {
    @Volatile private var stopping = false

    private val thread = Thread {
        try {
            val samples = Samples(rate, chunk)
            val buffer = ShortArray(rate / 50)
            while (!stopping) {
                val count = source.read(buffer)
                if (count <= 0 && stopping) break
                check(count > 0 && !source.silenced)
                if (!samples.accept(buffer, count)) return@Thread
            }
            samples.finish()
        } catch (_: RuntimeException) {
            if (!stopping) failed()
        } finally {
            synchronized(this) {
                stopping = true
                source.close()
            }
        }
    }
        .apply { start() }

    override fun close() {
        synchronized(this) {
            if (!stopping) {
                stopping = true
                try {
                    source.stop()
                } catch (_: IllegalStateException) {
                    // AudioRecord can become unavailable before stop unblocks its read.
                }
            }
        }
        if (Thread.currentThread() === thread) return
        var interrupted = false
        while (thread.isAlive) {
            try {
                thread.join()
            } catch (_: InterruptedException) {
                interrupted = true
            }
        }
        if (interrupted) Thread.currentThread().interrupt()
    }
}
