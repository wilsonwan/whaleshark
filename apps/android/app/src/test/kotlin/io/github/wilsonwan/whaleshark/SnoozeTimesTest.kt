package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SnoozeDay
import io.github.wilsonwan.whaleshark.saved.SnoozeTime
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SnoozeTimesTest {
    private val words = TimeWords(ZoneId.of("Europe/Berlin"), hours24 = true)

    private fun at(time: String) =
        LocalDateTime.parse(time).atZone(words.zone).toInstant().toEpochMilli()

    private fun day(day: SnoozeDay, time: String) = SnoozeTime.At(day, LocalTime.parse(time))

    private fun menu(now: String, times: List<SnoozeTime> = Settings.snoozeTimes.initial) =
        times.choices(at(now), words.zone).map {
            "${it.time.label} ${words.coming(it.until, at(now))}"
        }

    @Test
    fun theMenuNamesEachTimeSoonestFirst() {
        assertEquals(
            listOf(
                "For 1 hour 11:00",
                "For 3 hours 13:00",
                "This evening 18:00",
                "Tomorrow Wed 09:00",
                "Monday Mon 09:00",
            ),
            menu("2026-12-15T10:00"),
        )
        assertEquals(
            listOf(
                "For 1 hour 19:30",
                "For 3 hours 21:30",
                "Tomorrow Wed 09:00",
                "Monday Mon 09:00",
            ),
            menu("2026-12-15T18:30"),
        )
    }

    @Test
    fun aWeekdayIsNeverTodayAndTheSeventhDayHasItsDate() {
        val monday = listOf(day(SnoozeDay.MONDAY, "09:00"), day(SnoozeDay.SUNDAY, "09:00"))
        assertEquals(
            listOf("Sunday Sun 09:00", "Monday 21 Dec 09:00"),
            menu("2026-12-14T08:00", monday),
        )
        assertEquals(listOf("For 30 days 14 Jan 08:00"), menu("2026-12-15T08:00", after(43_200)))
    }

    private fun after(vararg minutes: Int) = minutes.map(SnoozeTime::After)

    @Test
    fun lengthsAreSaidInTheLargestWholeUnit() {
        assertEquals(
            listOf(
                "For 1 minute",
                "For 40 minutes",
                "For 1 hour",
                "For 90 minutes",
                "For 1 day",
                "For 36 hours",
                "For 2 days",
            ),
            after(1, 40, 60, 90, 1440, 2160, 2880).map { it.label },
        )
        assertEquals("Today", day(SnoozeDay.TODAY, "16:59").label)
        assertEquals("This evening", day(SnoozeDay.TODAY, "17:00").label)
    }

    @Test
    fun theSameMinuteStandsOnceUnderTheFirstName() {
        val times = after(60) + day(SnoozeDay.TODAY, "11:00") + after(30)
        assertEquals(
            listOf("For 30 minutes 10:30", "For 1 hour 11:00"),
            menu("2026-12-15T10:00", times),
        )
        assertEquals(emptyList<String>(), menu("2026-12-15T10:00", emptyList()))
        assertNull(day(SnoozeDay.TODAY, "10:00").until(at("2026-12-15T10:00"), words.zone))
    }

    @Test
    fun aClockTimeStaysTheSameOverBothChangesOfTheClocks() {
        for (saturday in listOf("2026-03-28T20:00", "2026-10-24T20:00")) {
            val sunday = saturday.replace("-28T20", "-29T09").replace("-24T20", "-25T09")
            val now = at(saturday)
            assertEquals(at(sunday), day(SnoozeDay.TOMORROW, "09:00").until(now, words.zone))
            assertEquals(now + 86_400_000, SnoozeTime.After(1440).until(now, words.zone))
        }
        assertEquals(
            at("2026-03-29T03:30"),
            day(SnoozeDay.TOMORROW, "02:30").until(at("2026-03-28T20:00"), words.zone),
        )
    }

    @Test
    fun whatAPersonEnteredIsCheckedAgainstThePresentTime() {
        val now = at("2026-12-15T10:00")
        val year = 365 * 86_400_000L
        assertEquals(now + 3_600_000, inAnHour(now))
        assertEquals(now + 3_660_000, inAnHour(now + 1))
        assertEquals(OwnSnooze.Until(now + 1), ownSnooze(now + 1, now))
        assertEquals(OwnSnooze.Until(now + year), ownSnooze(now + year, now))
        assertEquals(OwnSnooze.Until(now + year), ownSnooze("365", LengthUnit.DAYS, now))
        assertEquals(OwnSnooze.Until(now + 2_400_000), ownSnooze("40", LengthUnit.MINUTES, now))
        val passed = OwnSnooze.Refused("This time has passed. Choose a later one.")
        assertEquals(passed, ownSnooze(now, now))
        val far = OwnSnooze.Refused("Choose a time in the next 365 days.")
        assertEquals(far, ownSnooze(now + year + 1, now))
        assertEquals(far, ownSnooze("366", LengthUnit.DAYS, now))
        assertEquals(far, ownSnooze("9".repeat(40), LengthUnit.DAYS, now))
        val whole = OwnSnooze.Refused("Enter a whole number from 1.")
        for (bad in listOf("", " ", "0", "00", "-1", "1.5", "two")) assertEquals(
            whole,
            ownSnooze(bad, LengthUnit.HOURS, now),
        )
    }
}
