package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.time.LocalDateTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class DiagnosticsWordsTest {
    private val zone = ZoneId.of("Europe/Lisbon")
    private val words = DiagnosticsWords(zone, hours24 = true)

    private fun at(day: Int, hour: Int, minute: Int = 0) =
        LocalDateTime.of(2026, 3, day, hour, minute).atZone(zone).toInstant().toEpochMilli()

    private val now = at(12, 14, 30)
    private val from = at(6, 0)
    private val failed =
        Finding.Failed(
            "Git push failed 6 times",
            Finding.Why.NEW,
            6,
            0,
            at(11, 9),
            at(12, 14, 2),
            null,
            "",
        )
    private val slower = Finding.Slower("Slower", Finding.Part.USUAL, 3400.0, 1300.0, null, "")

    private fun line(
        finding: Finding,
        range: ReportRange = ReportRange.WEEK,
        compared: Boolean = true,
        from: Long = this.from,
    ): String {
        val none = emptyList<Nothing>()
        val report = DiagnosticsReport(from, now, null, compared, none, none, none, none)
        return words.line(finding, range, report, now)
    }

    @Test
    fun aFailureSaysSinceWhen() {
        assertEquals("New since yesterday, last at 14:02", line(failed))
        assertEquals("New, at 14:02", line(failed.copy(count = 1)))
        assertEquals(
            "New since yesterday, last at 14:02. The disk is full",
            line(failed.copy(cause = "The disk is full")),
        )
        assertEquals(
            "Once in the 7 days before, last at 14:02",
            line(failed.copy(why = Finding.Why.MORE, before = 1)),
        )
        val server = failed.copy(why = Finding.Why.SERVER)
        assertEquals("On Tuesday at 08:00", line(server.copy(count = 1, last = at(10, 8))))
        assertEquals("On 5 Mar at 08:00", line(server.copy(count = 1, last = at(5, 8))))
        assertEquals("First yesterday at 09:00, last at 14:02", line(server))
    }

    @Test
    fun withoutDaysToCompareWithNothingIsCalledNew() {
        assertEquals("First yesterday at 09:00, last at 14:02", line(failed, compared = false))
    }

    @Test
    fun whatGotSlowerSaysHowItWas() {
        assertEquals("Usually 3.4 s, was 1.3 s in the 7 days before", line(slower))
        assertEquals(
            "Usually 3.4 s since Tuesday, was 1.3 s",
            line(slower.copy(since = at(10, 0))),
        )
        assertEquals(
            "1 in 20 takes longer than 3.4 s, was 1.3 s in the 7 days before",
            line(slower.copy(part = Finding.Part.SLOW_END)),
        )
        assertEquals(
            "Usually 3.4 s, was 1.3 s before the update on Tuesday",
            line(slower, ReportRange.UPDATE, from = at(10, 11)),
        )
    }

    @Test
    fun columnsAndPartsHaveTheirWords() {
        assertEquals("Tue", words.shortColumn(at(10, 0), hours = false, many = false))
        assertEquals("10 Mar", words.shortColumn(at(10, 0), hours = false, many = true))
        assertEquals("09:00", words.shortColumn(at(10, 9), hours = true, many = true))
        assertEquals("Tuesday 10 Mar", words.column(at(10, 0), hours = false))
        assertEquals("Tue 09:00", words.column(at(10, 9), hours = true))
        val parts = mapOf(TurnPart.PERSON to 21 * 60_000.0, TurnPart.TESTS to 250_000.0)
        assertEquals("Tests 4 min 10 s, Waited for you 21 min", parts.words())
        assertEquals("Nothing", emptyMap<TurnPart, Double>().words())
    }

    @Test
    fun aPhoneWithTwelveHoursSaysThemSo() {
        val twelve = DiagnosticsWords(zone, hours24 = false)
        assertEquals("Tue 4:20 PM", twelve.shortMoment(at(10, 16, 20)))
        assertEquals("4 PM", twelve.shortColumn(at(10, 16), hours = true, many = true))
    }

    @Test
    fun lengthsAreRounded() {
        val told =
            listOf(0.0, 0.4, 120.4, 999.6, 3240.0, 9960.0, 59_700.0, 250_000.0, 7_500_000.0)
                .map(::took)
        assertEquals(
            listOf(
                "0 ms",
                "under 1 ms",
                "120 ms",
                "1.0 s",
                "3.2 s",
                "10 s",
                "1 min",
                "4 min 10 s",
                "2 h 5 min",
            ),
            told,
        )
    }

    @Test
    fun aSmallDifferenceIsTheSame() {
        assertEquals("same", beforeWords(110.0, 100.0))
        assertEquals("was 100 ms", beforeWords(60.0, 100.0))
        assertEquals("same", beforeWords(0.2, 0.9))
    }
}
