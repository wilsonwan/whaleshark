package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.SessionState
import org.junit.Assert.assertEquals
import org.junit.Test

class MissionWordsTest {
    private val minute = 60_000L
    private val now = 100 * 24 * 60 * minute

    private fun part(state: PartState, note: String = "", vararg pulls: Long) =
        MissionPart("id", "Payment page", state, note, null, pulls.toList(), 1)

    @Test
    fun timesAreShort() {
        assertEquals("just now", lasting(minute - 1))
        assertEquals("24 min", lasting(24 * minute))
        assertEquals("3 h", lasting(200 * minute))
        assertEquals("1 day", lasting(24 * 60 * minute))
        assertEquals("2 days", lasting(60 * 60 * minute))
        assertEquals("waiting 5 min", waiting(now - 5 * minute, now))
        assertEquals("just now", waiting(now, now))
    }

    @Test
    fun theProgressCountsParts() {
        assertEquals("No parts yet", progressWords(0, 0))
        assertEquals("0 of 1 part done", progressWords(0, 1))
        assertEquals("14 of 19 parts done", progressWords(14, 19))
    }

    @Test
    fun aPartSaysHowItGoes() {
        val works = session(SessionState.WORKING).copy(workingSince = now - 24 * minute)
        assertEquals("24 min", part(PartState.WORKING).words(works, now))
        assertEquals(
            "Being checked · 24 min · #12, #13",
            part(PartState.CHECKING, "", 12, 13).words(works, now),
        )
        assertEquals(
            "Waits for the logo",
            part(PartState.NEXT, "Waits for the logo").words(null, now),
        )
        assertEquals("Merged · #12", part(PartState.DONE, "Merged", 12).words(null, now))
        val failed = session(SessionState.ERROR)
        assertEquals("Stopped with an error", part(PartState.WORKING, "Tests").words(failed, now))
        assertEquals(PartTone.FAILED, part(PartState.WORKING).tone(failed))
        assertEquals(PartTone.WORKING, part(PartState.WORKING).tone(null))
        assertEquals(PartTone.DONE, part(PartState.DONE).tone(failed))
    }

    @Test
    fun newsAreCountedAndNeverEmpty() {
        assertEquals(
            "3 sessions reported · 2 parts merged · 1 decision",
            MissionNews(3, 2, 1).words(),
        )
        assertEquals("1 session reported", MissionNews(1, 0, 0).words())
        assertEquals("Update for the coordinator", MissionNews(0, 0, 0).words())
    }

    @Test
    fun foldedDaysAreCountedOnlyWhenAllAreThere() {
        val day = 24 * 60 * minute
        assertEquals("Yesterday and before · 212 messages", earlierWords(now - 1, now, 212, false))
        assertEquals("Earlier days · 1 message", earlierWords(now - 2 * day, now, 1, false))
        assertEquals("Earlier", earlierWords(now, now, 40, true))
    }

    @Test
    fun aFileOfTheMemoryIsCalledByItsWords() {
        assertEquals("Memory", memoryName("index.md"))
        assertEquals("How to release", memoryName("how-to-release.md"))
    }
}
