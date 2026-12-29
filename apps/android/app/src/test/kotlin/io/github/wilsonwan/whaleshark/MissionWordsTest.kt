package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import org.junit.Assert.assertEquals
import org.junit.Test

class MissionWordsTest {
    private val minute = 60_000L
    private val now = 100 * 24 * 60 * minute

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
        assertEquals("No threads yet", progressWords(0, 0))
        assertEquals("0 of 1 thread done", progressWords(0, 1))
        assertEquals("14 of 19 threads done", progressWords(14, 19))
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
    fun theLineAboutThreadsSaysWhatHappenedAndToWhich() {
        fun words(act: String, vararg titles: String) =
            ItemContent.Threads(act, titles.map { ThreadMention(it, null, it) }).words()
        assertEquals("Started a thread: Basket", words("started", "Basket"))
        assertEquals("Started 2 threads: Basket, Till", words("started", "Basket", "Till"))
        assertEquals("Wrote to a thread: Basket", words("sent", "Basket"))
        assertEquals("Wrote to 2 threads: Basket, Till", words("sent", "Basket", "Till"))
        assertEquals("Suggested a thread: Basket", words("suggested", "Basket"))
        assertEquals("Suggested 3 threads: A, B, C", words("suggested", "A", "B", "C"))
        assertEquals("Moved a session into the project: Basket", words("moved", "Basket"))
        assertEquals(
            "Moved 2 sessions into the project: Basket, Till",
            words("moved", "Basket", "Till"),
        )
        assertEquals("Took a thread out: Basket", words("left", "Basket"))
        assertEquals("Took 2 threads out: Basket, Till", words("left", "Basket", "Till"))
        assertEquals("Thread: Basket", words("put-aside", "Basket"))
        assertEquals("Threads: Basket, Till", words("put-aside", "Basket", "Till"))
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
