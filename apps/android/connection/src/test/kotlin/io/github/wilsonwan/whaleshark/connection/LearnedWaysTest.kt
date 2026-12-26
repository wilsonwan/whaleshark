package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LearnedWaysTest {
    @get:Rule val temporary = TemporaryFolder()

    private val home = Address("192.168.1.20", 22)
    private val tailnet = Address("100.101.102.103", 2222)
    private val id = "machine-1"
    private val learned = Learned("server-1", listOf(tailnet), tailnet)
    private lateinit var ways: LearnedWays

    private val file
        get() = temporary.root.resolve("learned-ways.json")

    @Before
    fun open() {
        ways = LearnedWays(temporary.root)
    }

    @Test
    fun whatWasLearnedIsReadAgain() {
        assertEquals(Learned(), ways.of(id))
        ways.keep(id, learned)
        assertEquals(learned, LearnedWays(temporary.root).of(id))
        assertEquals(Learned(), ways.of("machine-2"))
    }

    @Test
    fun aConnectionSavingItsLastAddressKeepsTheHubsNewerRoutes() {
        ways.keepHub(id, "server-1", listOf(home))
        val before = ways.of(id)
        ways.keepHub(id, "server-1", listOf(tailnet))
        ways.keep(id, before.copy(last = home))
        val saved = LearnedWays(temporary.root).of(id)
        assertEquals(listOf(tailnet), saved.fromHub)
        assertEquals(listOf(tailnet), saved.addresses)
        assertEquals(home, saved.last)
    }

    @Test
    fun aForgottenConnectionLeavesTheOthers() {
        val second = "machine-2"
        ways.keep(id, learned)
        ways.keep(second, learned)
        ways.forget(id)
        assertEquals(Learned(), ways.of(id))
        assertEquals(learned, ways.of(second))
    }

    @Test
    fun aFileThatCannotBeReadCountsAsNothing() {
        val broken =
            listOf(
                "",
                "[]",
                "{",
                """{"machine-1":4}""",
                """{"machine-1":{}}""",
                """{"machine-1":{"addresses":[{"host":"a b","port":1}]}}""",
                """{"machine-1":{"addresses":[{"host":"a","port":0}]}}""",
            )
        for (text in broken) {
            file.writeText(text)
            assertEquals(text, Learned(), ways.of(id))
        }
        ways.keep(id, learned)
        assertEquals(learned, ways.of(id))
    }

    @Test
    fun nothingIsWrittenForAConnectionThatLearnedNothing() {
        ways.forget(id)
        assertFalse(file.exists())
    }
}
