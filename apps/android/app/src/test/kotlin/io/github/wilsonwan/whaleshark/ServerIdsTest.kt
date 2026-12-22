package io.github.wilsonwan.whaleshark

import org.junit.Assert.assertEquals
import org.junit.Test

class ServerIdsTest {
    private fun at(connection: String, kept: String? = null, told: String? = null) =
        ServerAt(
            connection,
            kept,
            told?.let { ToldServer(it.substringBefore('@'), it.substringAfter('@')) },
        )

    private fun assertHeld(expected: Map<String, String>, vararg servers: ServerAt) =
        assertEquals(expected, settleServers(servers.toList()))

    @Test
    fun aConnectionHoldsWhatItsServerTellsAndKeepsItWhileOff() {
        assertHeld(mapOf("a" to "X"), at("a", told = "X@1"), at("b"))
        assertHeld(mapOf("a" to "X"), at("a", "X"))
        assertHeld(mapOf("a" to "Y"), at("a", "X", "Y@1"))
    }

    @Test
    fun oneRunningServerIsOneComputer() {
        val both = mapOf("a" to "X", "b" to "X")
        assertHeld(both, at("a", told = "X@1"), at("b", told = "X@1"))
        assertHeld(both, at("a", "X"), at("b", "X", "X@2"))
    }

    @Test
    fun anyOtherIsKeptApart() {
        assertHeld(mapOf("b" to "X"), at("a", told = "X@1"), at("b", "X", "X@2"))
        assertHeld(mapOf("a" to "X"), at("a", "X"), at("b", told = "X@1"))
        assertHeld(mapOf("a" to "X"), at("a", "X", "X@1"), at("b", "X", "X@2"))
    }
}
