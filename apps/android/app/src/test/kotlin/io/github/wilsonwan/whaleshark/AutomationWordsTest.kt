package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.LastRun
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.RunOutcome
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.ScheduleTime
import io.github.wilsonwan.whaleshark.theme.automationTemplates
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationWordsTest {
    private val zone = ZoneId.of("Europe/Berlin")
    private val words = TimeWords(zone, hours24 = true)
    private val now = at(14, 12)

    private fun at(day: Int, hour: Int) =
        ZonedDateTime.of(2026, 12, day, hour, 0, 0, 0, zone).toInstant().toEpochMilli()

    private fun daily(
        days: List<String>,
        times: List<String> = listOf("09:00"),
        at: String = zone.id,
    ) = words.time(ScheduleTime.Daily(times, days, at))

    @Test
    fun everyScreenSaysTimesInTheClockOfThePhone() {
        val at = Instant.parse("2026-12-02T13:05:06Z").toEpochMilli()
        val (half, whole) = listOf(false, true).map { TimeWords(ZoneOffset.UTC, it) }
        assertEquals("2 Dec 2026, 1:05 PM", half.dated(at))
        assertEquals("2 Dec 2026, 13:05", whole.dated(at))
    }

    @Test
    fun repeatsInPlainWords() {
        assertEquals("Weekdays at 09:00", daily(listOf("mon", "tue", "wed", "thu", "fri")))
        assertEquals("Weekends at 09:00", daily(listOf("sun", "sat")))
        assertEquals(
            "Mon, Wed at 08:30 and 17:00",
            daily(listOf("wed", "mon"), listOf("17:00", "08:30")),
        )
        assertEquals("Mon at 09:00 (Asia/Tokyo)", daily(listOf("mon"), at = "Asia/Tokyo"))
        assertEquals("Mon at 09:00 (Mars/Base)", daily(listOf("mon"), at = "Mars/Base"))
        for ((minutes, text) in
            mapOf(
                15 to "Every 15 minutes",
                60 to "Every hour",
                120 to "Every 2 hours",
                1440 to "Every day",
                10080 to "Every week",
            )) assertEquals(text, words.time(ScheduleTime.Every(minutes)))
        assertEquals("Once, Thu 17 Dec 14:00", words.time(ScheduleTime.Once(at(17, 14))))
        val twelve = TimeWords(zone, hours24 = false)
        assertEquals(
            "Mon at 9:00 AM",
            twelve.time(ScheduleTime.Daily(listOf("09:00"), listOf("mon"), zone.id)),
        )
    }

    @Test
    fun aTimeSaysOnlyWhatIsNeeded() {
        assertEquals("14:00", words.day(at(14, 14), now))
        assertEquals("Thu 14:00", words.day(at(17, 14), now))
        assertEquals("Mon 21 Dec 14:00", words.day(at(21, 14), now))
        assertEquals("Sun 13 Dec 14:00", words.day(at(13, 14), now))
        assertEquals("Today 09:00", words.past(at(14, 9), now))
        assertEquals("14:00", words.coming(at(14, 14), now))
        assertEquals("Sun 23:00", words.coming(at(20, 23), now))
        assertEquals("21 Dec 09:00", words.coming(at(21, 9), now))
        assertEquals("Thu 2:00 PM", TimeWords(zone, hours24 = false).coming(at(17, 14), now))
        assertEquals("Sun 13 Dec 09:00", words.past(at(13, 9), now))
    }

    private fun row(
        id: String,
        enabled: Boolean = true,
        next: Long? = 1,
        outcome: RunOutcome? = null,
        reason: String? = null,
    ): AutomationRow {
        val source =
            HomeSource(
                "m",
                "m",
                MachineIcon.entries.first(),
                null,
                DirectorySnapshot(null, emptyMap()),
            )
        val detail =
            Schedule(
                id,
                "Name $id",
                enabled,
                "prompt",
                ScheduleTime.Every(60),
                ScheduleTarget.Same("s"),
                null,
                null,
                next,
                1,
                reason,
            )
        val data = EntityData.Schedule(enabled, next, 1, outcome?.let { LastRun(it, 1) })
        return AutomationRow(source, Automation(id, data, detail, null, enabled, false))
    }

    @Test
    fun whatNeedsAttentionComesFirstThenTheNextToRun() {
        val list =
            automationList(
                listOf(
                    row("late", next = 9),
                    row("soon", next = 2, outcome = RunOutcome.STARTED),
                    row("off", enabled = false, next = null),
                    row("failed", next = 5, outcome = RunOutcome.FAILED),
                    row("ended", enabled = false, next = null, reason = "its session is gone"),
                )
            )
        fun ids(rows: List<AutomationRow>) = rows.map { it.automation.id }
        assertEquals(listOf("failed", "ended"), ids(list.attention))
        assertEquals(listOf("soon", "late"), ids(list.on))
        assertEquals(listOf("off"), ids(list.off))
    }

    @Test
    fun theFilterAndTheSearch() {
        val failed = row("failed", outcome = RunOutcome.FAILED)
        assertTrue(failed.shows(AutomationFilter.FAILED, ""))
        assertTrue(failed.shows(AutomationFilter.ON, "NAME fail"))
        assertFalse(failed.shows(AutomationFilter.OFF, ""))
        assertFalse(failed.shows(AutomationFilter.ALL, "other"))
        assertFalse(row("on").shows(AutomationFilter.FAILED, ""))
    }

    @Test
    fun theMessageOfATemplateSaysAllOfIt() {
        val template = automationTemplates.first { it.script != null }
        val draft = template.draft(0, words.zone)
        val message = agentMessage(AutomationValues(draft, null, words.zone.id), words)
        assertTrue(message.startsWith("Make an automation named “${template.name}”"))
        for (part in
            listOf(template.prompt, checkNotNull(template.script).trimEnd(), "When: ")) assertTrue(
            part in message
        )
        assertEquals(template.worktree, "in its own worktree" in message)
        val empty = agentMessage(AutomationValues(AutomationDraft(), null, words.zone.id), words)
        assertEquals(
            "Make an automation.\n\nWhen: Every day at 09:00\nWhere: a new session in this folder",
            empty,
        )
    }
}
