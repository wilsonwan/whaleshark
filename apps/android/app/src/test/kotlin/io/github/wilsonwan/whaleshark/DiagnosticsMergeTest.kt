package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DiagnosticsMergeTest {
    private val day = 86_400_000L

    private fun column(index: Int, minutes: Int) =
        TimeColumn(index * day, mapOf(TurnPart.AGENT to minutes * 60_000.0))

    private fun git(ms: Double, count: Double, before: Boolean = true) =
        MeasuredThing(
            "git",
            "Git",
            count,
            ms,
            ms,
            listOf(LengthCount(lengthBin(ms), count)),
            List(3) { TimeInColumn(ms, count) },
            MeasuredThing.Before(ms, listOf(LengthCount(lengthBin(ms), count))).takeIf { before },
            null,
        )

    private fun failed(title: String, why: Finding.Why = Finding.Why.NEW) =
        Finding.Failed(title, why, 1, 0, 0, 0, null, "")

    private val slower = Finding.Slower("Slower", Finding.Part.USUAL, 2.0, 1.0, null, "")

    private fun turn(ms: Double) = LongTurn("s$ms", 0, ms, false, emptyMap(), emptyList())

    private fun on(
        name: String,
        things: List<MeasuredThing> = emptyList(),
        columns: List<TimeColumn> = List(3) { column(it, 10) },
        findings: List<Finding> = emptyList(),
        turns: List<LongTurn> = emptyList(),
        compared: Boolean = true,
    ) =
        ComputerReport(
            name,
            name,
            DiagnosticsReport(0, 0, null, compared, findings, columns, things, turns),
        )

    @Test
    fun oneComputerKeepsTheNumbersThatItGave() {
        val times = MeasuredThing.Slower("Using Git", 2.6)
        val thing = merge(listOf(on("desk", listOf(git(123.4, 5.0).copy(slower = times))))).things
        assertEquals(123.4, thing.single().usual, 0.0)
        assertEquals(123.4, thing.single().before!!, 0.0)
        assertEquals(SlowerThing("Using Git", 2.6, null), thing.single().slower)
    }

    @Test
    fun theTimesOfSeveralCountAsOftenAsTheyWereMeasured() {
        val one =
            merge(
                listOf(on("desk", listOf(git(100.0, 90.0))), on("shelf", listOf(git(800.0, 10.0))))
            )
        val thing = one.things.single()
        assertEquals(100.0, thing.usual, 5.0)
        assertEquals(100.0, thing.before!!, 5.0)
        assertEquals(List(3) { 100.0 }, thing.line)
    }

    @Test
    fun aComputerWithoutATimeBeforeLeavesNothingToCompareWith() {
        val young = on("shelf", listOf(git(800.0, 10.0, before = false)))
        assertNull(
            merge(listOf(on("desk", listOf(git(100.0, 90.0))), young)).things.single().before
        )
    }

    @Test
    fun theSlowestOfSeveralIsNamedWithItsComputer() {
        fun slow(times: Double) =
            listOf(git(100.0, 1.0).copy(slower = MeasuredThing.Slower("Using Git", times)))
        val merged = merge(listOf(on("desk", slow(1.6)), on("shelf", slow(3.0))))
        assertEquals(
            "Using Git on shelf takes 3.0 times as long as before",
            merged.things.single().slower!!.words(),
        )
    }

    @Test
    fun columnsAddUpAlsoWhenOneBeganLater() {
        val merged = merge(listOf(on("desk"), on("shelf", columns = listOf(column(2, 5)))))
        assertEquals(
            listOf(10, 10, 15),
            merged.columns.map { (it.parts.total / 60_000).toInt() },
        )
    }

    @Test
    fun failuresComeBeforeWhatGotSlowerAndThoseOfAServerFirst() {
        val merged =
            merge(
                listOf(
                    on("desk", findings = listOf(slower)),
                    on(
                        "shelf",
                        findings = listOf(failed("Git"), failed("Crash", Finding.Why.SERVER)),
                        compared = false,
                    ),
                )
            )
        assertEquals(
            listOf("shelf Crash", "shelf Git", "desk Slower"),
            merged.findings.map { "${it.computer.name} ${it.finding.title}" },
        )
        assertEquals(listOf("shelf"), merged.young)
    }

    @Test
    fun theLongestTurnsOfAllAreAtMostFive() {
        val merged =
            merge(
                listOf(
                    on("desk", turns = listOf(9.0, 5.0, 1.0).map(::turn)),
                    on("shelf", turns = listOf(8.0, 7.0, 2.0).map(::turn)),
                )
            )
        assertEquals(listOf(9.0, 8.0, 7.0, 5.0, 2.0), merged.turns.map { it.turn.ms })
    }

    @Test
    fun aReportWithoutAnythingInItIsEmpty() {
        val nothing = on("desk", columns = listOf(TimeColumn(0, emptyMap())))
        assertTrue(merge(listOf(nothing)).empty)
        assertFalse(merge(listOf(nothing, on("shelf"))).empty)
    }

    @Test
    fun theLinesOfAChartAreRoundLengths() {
        val hour = 3_600_000.0
        assertEquals(listOf(0.0, 2 * hour, 4 * hour, 6 * hour, 8 * hour), axisLines(6.7 * hour))
        assertEquals(listOf(0.0, 60_000.0), axisLines(60_000.0))
        assertTrue(axisLines(5000 * hour).size <= 5)
    }
}
