package io.github.wilsonwan.whaleshark.protocol

import kotlin.random.Random
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class FramesTest {
    // Temporary cache check: OPT_IN_USAGE_ERROR
    private val mib = 1024 * 1024

    private fun FrameDecoder.drain(): List<DecodeResult> = generateSequence { next() }.toList()

    private fun bodies(results: List<DecodeResult>) = results.map {
        (it as DecodeResult.Message).body.decodeToString()
    }

    @Test
    fun readsFramesPushedOneByteAtATime() {
        val stream = wirePreamble + messageFrame("{\"a\":1}") + messageFrame("{}")
        val decoder = FrameDecoder()
        val results = stream.flatMap { byte ->
            decoder.push(byteArrayOf(byte))
            decoder.drain()
        }
        assertEquals(listOf("{\"a\":1}", "{}"), bodies(results))
    }

    @Test
    fun readsABodyOverManyBlocksSplitAnywhere() {
        val body = Random(7).nextBytes(300_000)
        val stream = wirePreamble + frame(MESSAGE_KIND, body)
        val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH)
        val random = Random(11)
        val results = mutableListOf<DecodeResult>()
        var offset = 0
        while (offset < stream.size) {
            val end = minOf(stream.size, offset + 1 + random.nextInt(100_000))
            decoder.push(stream.copyOfRange(offset, end))
            results += decoder.drain()
            offset = end
        }
        assertEquals(1, results.size)
        assertArrayEquals(body, (results[0] as DecodeResult.Message).body)
    }

    @Test
    fun aPreambleMismatchAtAnyByteFailsAtOnce() {
        for (index in wirePreamble.indices) {
            val decoder = FrameDecoder()
            val wrong = (wirePreamble[index] + 1).toByte()
            decoder.push(wirePreamble.copyOf(index) + wrong)
            assertEquals(
                "mismatch at byte $index",
                DecodeResult.Failure(StreamError.NoPreamble),
                decoder.next(),
            )
        }
    }

    @Test
    fun aLengthIsCheckedAgainstTheLimitAsSoonAsItIsRead() {
        for (limit in
            listOf(ProtocolLimits.MAX_FRAME_LENGTH_BEFORE_HELLO, ProtocolLimits.MAX_FRAME_LENGTH)) {
            val over = FrameDecoder(limit)
            over.push(wirePreamble + header(limit + 1L))
            assertEquals(
                DecodeResult.Failure(StreamError.FrameLength(limit + 1L, limit)),
                over.next(),
            )

            val at = FrameDecoder(limit)
            at.push(wirePreamble + frame(MESSAGE_KIND, ByteArray(limit - 1)))
            assertEquals(limit - 1, (at.next() as DecodeResult.Message).body.size)
        }
    }

    @Test
    fun aLengthOfZeroFails() {
        val decoder = FrameDecoder()
        decoder.push(wirePreamble + header(0))
        assertEquals(
            DecodeResult.Failure(
                StreamError.FrameLength(0, ProtocolLimits.MAX_FRAME_LENGTH_BEFORE_HELLO)
            ),
            decoder.next(),
        )
    }

    @Test
    fun aFailureStaysAndNothingMoreIsRead() {
        val decoder = FrameDecoder()
        decoder.push(wirePreamble + header(70_000))
        val failure = decoder.next()
        assertEquals(DecodeResult.Failure(StreamError.FrameLength(70_000, 65_536)), failure)
        decoder.push(messageFrame("{}"))
        assertEquals(failure, decoder.next())
        assertEquals(0L, decoder.allocatedBytes)
    }

    @Test
    fun memoryFollowsTheBytesReceivedNotTheDeclaredLength() {
        val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH)
        decoder.push(
            wirePreamble +
                header(ProtocolLimits.MAX_FRAME_LENGTH.toLong()) +
                byteArrayOf(MESSAGE_KIND.toByte())
        )
        assertNull(decoder.next())
        val piece = ByteArray(1024)
        var received = 0L
        var result: DecodeResult? = null
        while (received < ProtocolLimits.MAX_FRAME_LENGTH - 1) {
            val size =
                minOf(piece.size.toLong(), ProtocolLimits.MAX_FRAME_LENGTH - 1 - received).toInt()
            decoder.push(piece.copyOf(size))
            received += size
            result = decoder.next()
            if (result == null) {
                assertTrue(
                    "${decoder.allocatedBytes} bytes allocated after $received received: at most the bytes received and one 64 KiB block",
                    decoder.allocatedBytes <= received + 64 * 1024,
                )
            }
        }
        assertEquals(
            ProtocolLimits.MAX_FRAME_LENGTH - 1,
            (result as DecodeResult.Message).body.size,
        )
    }

    @Test
    fun aFrameOfAnotherKindIsSkippedWithoutHoldingItsBody() {
        val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH)
        decoder.push(
            wirePreamble + header(ProtocolLimits.MAX_FRAME_LENGTH.toLong()) + byteArrayOf(0x7f)
        )
        val piece = ByteArray(64 * 1024)
        repeat((ProtocolLimits.MAX_FRAME_LENGTH - 1) / piece.size) {
            decoder.push(piece)
            assertNull(decoder.next())
            assertEquals("an unknown kind's body holds no memory", 0L, decoder.allocatedBytes)
        }
        decoder.push(
            ByteArray((ProtocolLimits.MAX_FRAME_LENGTH - 1) % piece.size) + messageFrame("{}")
        )
        assertEquals(listOf("{}"), bodies(decoder.drain()))
    }

    @Test
    fun aDataFrameIsSkippedAndTheNextMessageRead() {
        val decoder = FrameDecoder(ProtocolLimits.MAX_FRAME_LENGTH)
        val data = frame(0x02, byteArrayOf(0, 0, 0, 1) + ByteArray(mib))
        decoder.push(wirePreamble + data + messageFrame("{\"b\":2}"))
        assertEquals(listOf("{\"b\":2}"), bodies(decoder.drain()))
    }

    @Test
    fun aFrameOfOnlyAKindHasAnEmptyBody() {
        val decoder = FrameDecoder()
        decoder.push(wirePreamble + frame(MESSAGE_KIND, ByteArray(0)))
        assertEquals(0, (decoder.next() as DecodeResult.Message).body.size)
    }

    @Test
    fun encodeFrameWritesTheLengthKindAndBody() {
        assertArrayEquals(
            byteArrayOf(0, 0, 0, 3, 1, 'h'.code.toByte(), 'i'.code.toByte()),
            encodeFrame(MESSAGE_KIND, "hi".encodeToByteArray()),
        )
    }

    @Test
    fun encodeFrameRefusesAFrameOver16Mib() {
        assertEquals(
            4 + ProtocolLimits.MAX_FRAME_LENGTH,
            encodeFrame(1, ByteArray(ProtocolLimits.MAX_FRAME_LENGTH - 1)).size,
        )
        assertThrows(IllegalArgumentException::class.java) {
            encodeFrame(1, ByteArray(ProtocolLimits.MAX_FRAME_LENGTH))
        }
    }

    @Test
    fun thePreambleIsTheAsciiTextAndALineFeed() {
        assertArrayEquals("WHALESHARK\n".encodeToByteArray(), PREAMBLE)
    }
}
