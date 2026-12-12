package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StatusLineReaderTest {
    private val reader = StatusLineReader()

    private fun bytes(text: String) = text.toByteArray(Charsets.ISO_8859_1)

    private fun line(reason: String) = "WHALESHARK-ATTACH 1 $reason\n"

    private fun feed(text: String) = reader.feed(bytes(text))

    private fun statusOf(text: String): AttachStatus {
        val progress = StatusLineReader().feed(bytes(line(text)))
        return (progress as StatusLineProgress.Line).status
    }

    private fun assertLine(progress: StatusLineProgress, status: AttachStatus, rest: ByteArray) {
        assertTrue("$progress", progress is StatusLineProgress.Line)
        progress as StatusLineProgress.Line
        assertEquals(status, progress.status)
        assertArrayEquals(rest, progress.rest)
    }

    private fun failure(progress: StatusLineProgress) =
        (progress as StatusLineProgress.Failed).failure

    @Test
    fun aLineWithNothingBeforeItIsReadAndTheBytesAfterItAreKept() {
        val protocol = byteArrayOf(0, 1, 0xff.toByte(), 10, 13, 0x57)
        assertLine(reader.feed(bytes(line("ok")) + protocol), AttachStatus.Ok, protocol)
    }

    @Test
    fun aChunkThatEndsAtTheLineFeedLeavesNoRest() {
        assertLine(feed(line("ok")), AttachStatus.Ok, ByteArray(0))
    }

    @Test
    fun theProtocolBytesAfterTheLineAreNotLookedAt() {
        val rest = bytes("WHALESHARK-ATTACH 1 not-running\n" + "x".repeat(70_000))
        assertLine(reader.feed(bytes(line("ok")) + rest), AttachStatus.Ok, rest)
    }

    @Test
    fun outputBeforeTheLineIsDiscarded() {
        val progress =
            feed("Last login: today\nWelcome to the box\n\n  motd\n" + line("ok") + "tail")
        assertLine(progress, AttachStatus.Ok, bytes("tail"))
    }

    @Test
    fun binaryOutputBeforeTheLineIsDiscarded() {
        val noise =
            ByteArray(1000) { (it * 31).toByte() }.filter { it != 10.toByte() }.toByteArray()
        val progress = reader.feed(noise + 10 + bytes(line("ok")))
        assertLine(progress, AttachStatus.Ok, ByteArray(0))
    }

    @Test
    fun noLineYetNeedsMore() {
        assertEquals(StatusLineProgress.NeedMore, feed("Welcome\n"))
        assertEquals(StatusLineProgress.NeedMore, feed("WHALESHARK-ATTACH 1 o"))
        assertEquals(StatusLineProgress.NeedMore, feed(""))
    }

    @Test
    fun theLineIsFoundWhenSplitAcrossChunksAtEveryPoint() {
        val text = "banner\n" + line("ok") + "rest"
        for (split in 0..text.length) {
            val fresh = StatusLineReader()
            val first = fresh.feed(bytes(text.substring(0, split)))
            val progress =
                if (first is StatusLineProgress.NeedMore) fresh.feed(bytes(text.substring(split)))
                else first
            val lineEnd = text.length - "rest".length
            val expectedRest = if (split >= lineEnd) text.substring(lineEnd, split) else "rest"
            assertLine(progress, AttachStatus.Ok, bytes(expectedRest))
        }
    }

    @Test
    fun theLineIsFoundWhenFedOneByteAtATime() {
        val text = "banner\nWHALESHARK-ATT\nWHALESHARK\n" + line("not-running") + "rest"
        val fresh = StatusLineReader()
        var progress: StatusLineProgress = StatusLineProgress.NeedMore
        for (byte in bytes(text)) {
            progress = fresh.feed(byteArrayOf(byte))
            if (progress !is StatusLineProgress.NeedMore) break
        }
        assertLine(progress, AttachStatus.NotRunning, ByteArray(0))
    }

    @Test
    fun theRestOfTheChunkWithTheLineFeedIsKeptWhenTheLineWasSplit() {
        assertEquals(StatusLineProgress.NeedMore, feed("WHALESHARK-ATTACH 1 ok"))
        assertLine(feed("\nabc"), AttachStatus.Ok, bytes("abc"))
    }

    @Test
    fun aLineThatDoesNotStartTheLineIsDiscarded() {
        assertEquals(StatusLineProgress.NeedMore, feed("x WHALESHARK-ATTACH 1 ok\n"))
        assertEquals(StatusLineProgress.NeedMore, feed(" WHALESHARK-ATTACH 1 ok\n"))
        assertEquals(StatusLineProgress.NeedMore, feed("whaleshark-attach 1 ok\n"))
        assertEquals(StatusLineProgress.NeedMore, feed("WHALESHARK-ATTACH1 ok\n"))
        assertEquals(StatusLineProgress.NeedMore, feed("WHALESHARK-ATTACH\n"))
        assertLine(feed(line("not-installed")), AttachStatus.NotInstalled, ByteArray(0))
    }

    @Test
    fun aCarriageReturnBeforeTheLineFeedMakesTheReasonUnknown() {
        assertLine(feed("WHALESHARK-ATTACH 1 ok\r\n"), AttachStatus.Unknown, ByteArray(0))
    }

    @Test
    fun everyReasonIsRead() {
        assertEquals(AttachStatus.Ok, statusOf("ok"))
        assertEquals(AttachStatus.NotInstalled, statusOf("not-installed"))
        assertEquals(AttachStatus.NotRunning, statusOf("not-running"))
        assertEquals(AttachStatus.Unusable("EACCES"), statusOf("unusable EACCES"))
    }

    @Test
    fun anythingElseIsUnknown() {
        for (reason in
            listOf(
                "OK",
                "ok ",
                "okay",
                "",
                "wat",
                "unusable",
                "Not-Installed",
                "not-installed x",
            )) {
            assertEquals(reason, AttachStatus.Unknown, statusOf(reason))
        }
        assertLine(
            StatusLineReader().feed(bytes("WHALESHARK-ATTACH 1_ok\n")),
            AttachStatus.Unknown,
            ByteArray(0),
        )
        assertLine(feed("WHALESHARK-ATTACH 2 ok\n"), AttachStatus.Unknown, ByteArray(0))
        assertLine(
            StatusLineReader().feed(bytes("WHALESHARK-ATTACH ok\n")),
            AttachStatus.Unknown,
            ByteArray(0),
        )
        assertLine(
            StatusLineReader().feed(bytes("WHALESHARK-ATTACH 11 ok\n")),
            AttachStatus.Unknown,
            ByteArray(0),
        )
        assertLine(
            StatusLineReader().feed(bytes("WHALESHARK-ATTACH \n")),
            AttachStatus.Unknown,
            ByteArray(0),
        )
    }

    @Test
    fun anUnusableCodeIsKeptOnlyWhenItIs1To32OfUpperCaseDigitsAndUnderscore() {
        assertEquals(AttachStatus.Unusable("E"), statusOf("unusable E"))
        assertEquals(AttachStatus.Unusable("A_Z_0_9"), statusOf("unusable A_Z_0_9"))
        assertEquals(AttachStatus.Unusable("A".repeat(32)), statusOf("unusable ${"A".repeat(32)}"))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable ${"A".repeat(33)}"))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable "))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable eacces"))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable E-ACCES"))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable EACCES x"))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable É"))
        assertEquals(AttachStatus.Unusable(null), statusOf("unusable \$(rm)"))
    }

    @Test
    fun aLineOf128BytesIsAllowedAndOf129Fails() {
        val prefix = "WHALESHARK-ATTACH 1 "
        assertLine(
            feed(prefix + "x".repeat(128 - prefix.length) + "\n"),
            AttachStatus.Unknown,
            ByteArray(0),
        )
        assertEquals(
            StatusLineFailure.LineTooLong,
            failure(
                StatusLineReader().feed(bytes(prefix + "x".repeat(129 - prefix.length) + "\n"))
            ),
        )
    }

    @Test
    fun aLongLineFailsBeforeItsLineFeedArrives() {
        val prefix = "WHALESHARK-ATTACH 1 "
        assertEquals(
            StatusLineProgress.NeedMore,
            StatusLineReader().feed(bytes(prefix + "x".repeat(128 - prefix.length))),
        )
        assertEquals(
            StatusLineFailure.LineTooLong,
            failure(StatusLineReader().feed(bytes(prefix + "x".repeat(129 - prefix.length)))),
        )
    }

    @Test
    fun theLimitOf128BytesHoldsWhenTheLineIsFedOneByteAtATime() {
        for ((length, fails) in listOf(128 to false, 129 to true)) {
            val text = "WHALESHARK-ATTACH 1 " + "x".repeat(length - 20) + "\n"
            val fresh = StatusLineReader()
            var progress: StatusLineProgress = StatusLineProgress.NeedMore
            for (byte in bytes(text)) {
                progress = fresh.feed(byteArrayOf(byte))
                if (progress !is StatusLineProgress.NeedMore) break
            }
            assertEquals(fails, progress is StatusLineProgress.Failed)
        }
    }

    @Test
    fun aLongLineThatDoesNotStartTheLineIsOnlyDiscarded() {
        assertEquals(StatusLineProgress.NeedMore, feed("x".repeat(5000) + "\n"))
        assertLine(feed(line("ok")), AttachStatus.Ok, ByteArray(0))
    }

    @Test
    fun aDiscardedPartOf65536BytesIsAllowedAnd65537Fail() {
        val allowed = "x".repeat(65_535) + "\n"
        assertEquals(65_536, allowed.length)
        assertLine(feed(allowed + line("ok")), AttachStatus.Ok, ByteArray(0))

        val over = "x".repeat(65_536) + "\n"
        assertEquals(
            StatusLineFailure.TooMuchBeforeLine,
            failure(StatusLineReader().feed(bytes(over + line("ok")))),
        )
    }

    @Test
    fun theDiscardLimitFailsWithoutWaitingForALine() {
        assertEquals(
            StatusLineProgress.NeedMore,
            StatusLineReader().feed(ByteArray(65_536) { 'x'.code.toByte() }),
        )
        assertEquals(
            StatusLineFailure.TooMuchBeforeLine,
            failure(StatusLineReader().feed(ByteArray(65_537) { 'x'.code.toByte() })),
        )
    }

    @Test
    fun theDiscardLimitCountsAcrossChunks() {
        val fresh = StatusLineReader()
        for (i in 0 until 64) {
            assertEquals(
                StatusLineProgress.NeedMore,
                fresh.feed(ByteArray(1024) { 'x'.code.toByte() }),
            )
        }
        assertEquals(
            StatusLineFailure.TooMuchBeforeLine,
            failure(fresh.feed(byteArrayOf('x'.code.toByte()))),
        )
    }

    @Test
    fun theDiscardLimitCountsBytesThatLookedLikeTheStartOfALine() {
        val lookalike = "WHALESHARK-ATTACH\n"
        val repeats = 65_536 / lookalike.length
        val filler = "y".repeat(65_536 - repeats * lookalike.length - 1) + "\n"
        val allowed = lookalike.repeat(repeats) + filler
        assertEquals(65_536, allowed.length)
        assertLine(feed(allowed + line("ok")), AttachStatus.Ok, ByteArray(0))
        assertEquals(
            StatusLineFailure.TooMuchBeforeLine,
            failure(
                StatusLineReader().feed(bytes(allowed + "WHALESHARK-ATTACH 1 ok".take(5) + "x"))
            ),
        )
    }

    @Test
    fun theStatusLineItselfIsNotCountedAsDiscarded() {
        assertLine(
            feed("x".repeat(65_535) + "\n" + line("unusable EACCES")),
            AttachStatus.Unusable("EACCES"),
            ByteArray(0),
        )
    }

    @Test
    fun nothingIsReadAfterTheResult() {
        feed(line("ok"))
        val failure = runCatching { feed("more") }.exceptionOrNull()
        assertTrue("$failure", failure is IllegalStateException)
    }

    @Test
    fun nothingIsReadAfterAFailure() {
        feed("x".repeat(65_537))
        val failure = runCatching { feed(line("ok")) }.exceptionOrNull()
        assertTrue("$failure", failure is IllegalStateException)
    }
}
