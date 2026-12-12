package io.github.wilsonwan.whaleshark.setup

import org.junit.Assert.*
import org.junit.Test

internal const val MARKER = "WHALESHARK-SETUP\n"

class OutputTest {
    @Test
    fun markerAndTailBoundariesAreIndependent() {
        for (operation in Operation.entries) {
            val output = Output(operation) {}
            val short = operation in listOf(Operation.PREVIEW, Operation.ROLLBACK, Operation.LINGER)
            for ((stream, limit) in
                listOf(
                    output.stdout to if (short) 4096 else 65536,
                    output.stderr to if (short) 4096 else 16384,
                )) {
                stream.read(ByteArray(65535))
                for (b in ("\n" + MARKER).encodeToByteArray()) stream.read(byteArrayOf(b))
                assertTrue(stream.marked)
                val bytes = ByteArray(limit) { it.toByte() }
                bytes.asList().chunked(1023).forEach { stream.read(it.toByteArray()) }
                assertFalse(stream.truncated)
                assertArrayEquals(bytes, stream.bytes())
                stream.read(byteArrayOf(9))
                assertTrue(stream.truncated)
                assertArrayEquals(bytes.copyOfRange(1, limit) + 9.toByte(), stream.bytes())
                stream.read(ByteArray(16384) { 12 })
                assertEquals(
                    minOf(limit, 16384),
                    stream.bytes().takeLastWhile { it == 12.toByte() }.size,
                )
            }
        }
    }

    @Test
    fun preamblesNeverBecomeDiagnostics() {
        val out = Output(Operation.STAGE) {}
        for (stream in listOf(out.stdout, out.stderr)) {
            stream.read("secret".encodeToByteArray())
            stream.read(ByteArray(65529) + 10.toByte())
            assertFalse(stream.marked)
            assertFalse(stream.excess)
            stream.read("W".encodeToByteArray())
            assertTrue(stream.excess)
            assertThrows(ExcessPreamble::class.java) { stream.read(MARKER.encodeToByteArray()) }
            assertEquals("", stream.text())
        }
    }

    @Test
    fun onlyTheLastCompleteLineCanFinishStaging() {
        val longest = "STAGED /" + "a".repeat(4095)
        fun complete(text: String): Boolean {
            val out = Output(Operation.STAGE) {}
            (MARKER + text).encodeToByteArray().forEach { out.read(byteArrayOf(it)) }
            return out.completeStage
        }
        assertTrue(complete("$longest\n"))
        assertTrue(complete("x".repeat(90000) + "\nSTAGED /$(oops) '\n"))
        for (bad in
            listOf(
                "",
                longest,
                "${longest}x\n",
                "$longest\nx",
                "$longest\n\n",
                "STAGED relative\n",
                "STAGED /x\u0080\n",
                "STAGED /x\r\n",
                "STAGED /x\u0000\n",
                "x".repeat(4104) + "STAGED /ok\n",
            )) assertFalse(complete(bad))
    }

    @Test
    fun progressAndFailureUseCompleteKnownLines() {
        val steps = mutableListOf<Step>()
        val out = Output(Operation.INSTALL, steps::add)
        for (text in
            listOf(
                MARKER,
                "STEP down",
                "load\nSTEP other\nSTEP download\nSTEP cleanup\nSTEP unpack",
            )) out.read(text.encodeToByteArray())
        assertEquals(listOf(Step.DOWNLOAD, Step.CLEANUP), steps)
        assertEquals(Step.DOWNLOAD, out.failedStep)
        out.stderr.read(
            (MARKER + "hidden\n" + "row\n".repeat(19) + "last\u001b\u200b\u202e")
                .encodeToByteArray()
        )
        val message = out.diagnostic(4, "reason")
        assertTrue(message.startsWith("download failed (exit 4). reason\nrow"))
        assertFalse(message.contains("hidden"))
        assertTrue(message.endsWith("last?[U+200B][U+202E]"))
        out.stderr.read(("a".repeat(20000) + "end").encodeToByteArray())
        val long = out.diagnostic(1, "reason")
        assertEquals(4000, long.length)
        assertTrue(long.endsWith("end"))
    }

    @Test
    fun splitDuplicateMarkersAreRejectedOnlyOnCompleteLines() {
        for (i in 1 until MARKER.length) {
            val stream = Stream(4096)
            val data = "embedded $MARKER" + "WHALESHARK-SETUP extra\n"
            stream.read((MARKER + data + MARKER.take(i)).encodeToByteArray())
            assertEquals(data + MARKER.take(i), stream.text())
            assertThrows(DuplicateMarker::class.java) {
                stream.read(MARKER.drop(i).encodeToByteArray())
            }
        }
    }

    @Test
    fun theStagedPathMustBeUtf8() {
        val out = Output(Operation.STAGE) {}
        out.read((MARKER + "STAGED /é\n").encodeToByteArray())
        assertTrue(out.completeStage)
        out.read("STAGED /".encodeToByteArray() + 0xff.toByte() + 10.toByte())
        assertFalse(out.completeStage)
    }

    @Test
    fun combinedDiagnosticUsesExactlyTheLast64KiB() {
        val out = Output(Operation.INSTALL) {}
        out.read((MARKER + "XY" + " ".repeat(65534)).encodeToByteArray())
        assertEquals("install failed (exit 1). reason\nY", out.diagnostic(1, "reason"))
        out.read(("\nhelpful" + " ".repeat(20000)).encodeToByteArray())
        assertTrue(out.diagnostic(1, "reason").endsWith("helpful"))
    }
}
