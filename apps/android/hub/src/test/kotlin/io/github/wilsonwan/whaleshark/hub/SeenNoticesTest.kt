package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SeenNoticesTest {
    private val session = NoticeSubject("s")

    @Test
    fun aNoticeIsKnownAgainAfterARestart() = runTest {
        val storage = MemoryStorage()
        val seen = choice(storage).first.seen
        seen.saw(LAMP, session, "1")
        seen.saw(LAMP, session, "2")
        seen.saw(LAMP, NoticeSubject("s", NoticeAbout.AUTOMATION), "3")
        seen.saw(LAMP, NoticeSubject("s", NoticeAbout.GUEST), "4")
        val later = choice(storage).first.seen
        assertTrue(later.has(LAMP, NoticeSubject("s", NoticeAbout.GUEST), "4"))
        assertFalse(later.has(LAMP, session, "4"))
        val hub = NoticeSubject("hub", NoticeAbout.CHANGE)
        assertFalse(later.hasFromAny(hub, "5"))
        later.saw(KILN, hub, "5")
        assertTrue(choice(storage).first.seen.hasFromAny(hub, "5"))
        assertTrue(later.has(LAMP, session, "1") && later.has(LAMP, session, "2"))
        assertFalse(later.has(LAMP, session, "3"))
        assertTrue(later.has(LAMP, NoticeSubject("s", NoticeAbout.AUTOMATION), "3"))
        assertFalse(later.has(KILN, session, "1"))
        assertTrue(later.hasNewer(LAMP, session, "1"))
        assertFalse(later.hasNewer(LAMP, session, "2"))
    }

    @Test
    fun whatIsKeptHasALimitForEachComputerAndInAll() = runTest {
        val storage = MemoryStorage()
        val seen = choice(storage).first.seen
        repeat(101) { seen.saw(LAMP, NoticeSubject("s$it"), "n$it") }
        assertFalse(seen.has(LAMP, NoticeSubject("s0"), "n0"))
        assertTrue(seen.has(LAMP, NoticeSubject("s1"), "n1"))
        repeat(64) { seen.saw("computer-$it", session, "1") }
        assertFalse(seen.has(LAMP, NoticeSubject("s1"), "n1"))
        assertEquals(64, storage.texts.size)
    }

    @Test
    fun whatAnOlderAppStoredIsStillKnown() = runTest {
        val storage =
            MemoryStorage(
                mutableMapOf("seen.$LAMP" to """[["s",false,"1",""],["s",true,"2",""]]""")
            )
        val seen = choice(storage).first.seen
        assertTrue(seen.has(LAMP, session, "1"))
        assertTrue(seen.has(LAMP, NoticeSubject("s", NoticeAbout.AUTOMATION), "2"))
    }

    @Test
    fun aDamagedRecordIsDropped() = runTest {
        val storage =
            MemoryStorage(
                mutableMapOf("seen.$LAMP" to "[[1", "seen.$KILN" to """[["s","later","1",""]]""")
            )
        assertFalse(choice(storage).first.seen.has(LAMP, session, "1"))
        assertEquals(emptyMap<String, String>(), storage.texts)
    }
}
