package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ChangeKind
import io.github.wilsonwan.whaleshark.protocol.ForgeTask
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ForgeLinesTest {
    private fun task(status: String, result: String?, started: Long?, done: Long?) =
        ForgeTask("test", status, result, started, done)

    @Test
    fun tasksSayTheirStateInWordsAndColour() {
        val failed = taskState("completed", "failed")
        assertEquals("Failed", failed.words)
        assertEquals(ColorTokens.statusError, failed.color)
        assertEquals("Running", taskState("running", null).words)
        assertEquals("Timed out", taskState("completed", "timed-out").words)
        assertEquals("Done", taskState("completed", "neutral").words)
        assertNull(taskState("completed", "skipped").color)
    }

    @Test
    fun checksAndFilesSayTheirState() {
        assertEquals(ColorTokens.statusDone, checkState("passed").color)
        assertEquals("Pending", checkState("pending").words)
        assertEquals("Added", ChangeKind.ADDED.forgeState().words)
        assertEquals(ColorTokens.githubClosed, ChangeKind.DELETED.forgeState().color)
    }

    @Test
    fun timingIsTheDurationOnceFinishedAndTheStartWhileRunning() {
        assertEquals("3m 00s", task("completed", "passed", 0, 180_000).timing())
        assertEquals("started ${forgeDate(1_000)}", task("running", null, 1_000, null).timing())
        assertNull(task("queued", null, null, null).timing())
    }
}
