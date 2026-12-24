package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.BackgroundEnd
import io.github.wilsonwan.whaleshark.protocol.BackgroundKind
import io.github.wilsonwan.whaleshark.protocol.BackgroundOutcome
import io.github.wilsonwan.whaleshark.protocol.SessionBackground
import org.junit.Assert.*
import org.junit.Test

class BackgroundTest {
    private fun entry(id: String, since: Long, end: BackgroundOutcome? = null) =
        SessionBackground(
            id,
            BackgroundKind.COMMAND,
            "pnpm $id",
            since,
            null,
            true,
            end?.let { BackgroundEnd(since + 5, it) },
        )

    private fun rows(vararg entries: SessionBackground) =
        backgroundRows(entries.toList(), emptyList()) { it.key }

    private fun List<BackgroundRow>.states() = map { it.key to it.state }

    @Test
    fun thePillCountsOnlyWhatGoesOn() {
        assertEquals(
            PillWords("1 running", asks = false),
            pillWords(rows(entry("dev", 1), entry("test", 2, BackgroundOutcome.DONE))),
        )
        assertNull(pillWords(rows(entry("test", 2, BackgroundOutcome.FAILED))))
    }

    @Test
    fun anOpenListKeepsWhatEndedInItAndTakesNoEndFromBefore() {
        val before = rows(entry("dev", 1), entry("test", 2))
        val now =
            rows(
                entry("old", 0, BackgroundOutcome.DONE),
                entry("test", 2, BackgroundOutcome.FAILED),
                entry("new", 3),
            )
        assertEquals(
            listOf(
                "dev" to SubagentState.STOPPED,
                "test" to SubagentState.FAILED,
                "new" to SubagentState.RUNNING,
            ),
            shownRows(before, now).states(),
        )
    }

    @Test
    fun theOldestComesFirst() {
        assertEquals(
            listOf("a", "b", "c"),
            rows(entry("c", 9), entry("a", 1), entry("b", 4)).map { it.key },
        )
    }

    @Test
    fun whatRunsSaysHowLongFromTenSecondsOnAndWhatEndedAlwaysDoes() {
        val row = rows(entry("dev", 0)).single()
        assertEquals(
            listOf(null, "10s", "12m 04s"),
            listOf(9_999L, 10_000L, 724_000L).map(row::ranFor),
        )
        val failed = row.copy(state = SubagentState.FAILED, endedAt = 4_000)
        assertEquals("4s", failed.ranFor(99_000))
        assertNull(row.copy(state = SubagentState.STOPPED).ranFor(99_000))
    }
}
