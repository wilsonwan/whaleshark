package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class HalfWorkTest {
    private val work =
        WrittenWork(
            "Add \"the\" form",
            setOf("a.kt"),
            setOf(".env"),
            setOf("a.kt", "b.kt", ".env"),
            WrittenPull("Title", "Line\nline", "main", true, "Message", "topic"),
            WrittenComment("a.kt", LinePlace(true, 7, "old()", "row"), "Why?", 3L to "Wh"),
            restage = setOf("b.kt"),
        )

    private fun HalfWork.ended() = HalfWork().also { it.restore(save()) }

    @Test
    fun anUnfinishedFileRangeKeepsItsOriginalTextAndEdit() {
        val place = LinePlace(false, 6, "  fee\n  rate", "6", 5, "file")
        val current = work.copy(comment = WrittenComment("fee.ts", place, "More", 3L to "Old"))
        val before = HalfWork()
        before.follow("m", "s") { current }
        assertEquals(current, before.ended().of("m", "s"))
    }

    @Test
    fun workComesBackAfterTheAppWasClosed() {
        val before = HalfWork()
        before.follow("m", "s") { work }
        before.follow("m", "message") { WrittenWork("Only this") }
        before.follow("m", "none") { WrittenWork() }
        val after = before.ended().ended()
        assertEquals(work, after.of("m", "s"))
        assertEquals(WrittenWork("Only this"), after.of("m", "message"))
        assertNull(after.of("m", "none"))
        assertNull(after.of("other", "s"))
        after.removeMachine("m")
        assertNull(after.of("m", "s"))
    }

    @Test
    fun newerWorkWinsOverTheSavedOne() {
        val before = HalfWork()
        before.follow("m", "s") { work }
        val after = HalfWork()
        after.follow("m", "s") { WrittenWork("Newer") }
        after.restore(before.save())
        assertEquals(WrittenWork("Newer"), after.of("m", "s"))
    }

    @Test
    fun onlyTheNewestWorkThatFitsIsSaved() {
        val before = HalfWork()
        for (i in 1..16) before.follow("m", "s$i") { WrittenWork("x".repeat(9000)) }
        assertTrue(before.save().length <= 101_000)
        val after = before.ended()
        assertNotNull(after.of("m", "s16"))
        assertNull(after.of("m", "s1"))
    }

    @Test
    fun aChoiceThatDoesNotFitChoosesNoFile() {
        val before = HalfWork()
        val files = (1..9000).map { "src/folder/file$it.kt" }.toSet()
        before.follow("m", "s") { WrittenWork("Words", files, known = files) }
        assertEquals(WrittenWork(known = emptySet()), before.ended().of("m", "s"))
    }

    @Test
    fun noKeyIsSaved() {
        val key = "ghp_" + "a1B2".repeat(9)
        val before = HalfWork()
        before.follow("m", "s") {
            work.copy(
                message = "Use $key",
                pull = WrittenPull("T $key", "B $key", key, false, key),
                comment = WrittenComment("a.kt", LinePlace(false, 1, key, "r"), key, 1L to key),
            )
        }
        val saved = before.save()
        assertFalse(saved, key in saved)
        assertTrue(checkNotNull(before.ended().of("m", "s")?.message).startsWith("Use "))
    }
}
