package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SchedulesTest {
    private val methods = ExportedExamples.table("methods")
    private val gets = results("schedules.get")
    private val plain = gets.first().obj("schedule")
    private val history = results("schedules.runs").single()

    private fun results(method: String) = methods.obj(method).objects("result")

    private fun read(schedule: JsonObject) =
        SessionMethods.schedule.result(buildJsonObject { put("schedule", schedule) })

    private fun trigger(time: String) =
        plain.with("trigger", Json.parseToJsonElement("""{"kind":"time","time":$time}"""))

    @Test
    fun exportedAutomationsAndRunsAreRead() {
        val (first, checked) = gets.map { SessionMethods.schedule.result(it) }
        assertEquals(plain.str("name"), first.name)
        assertNull(first.madeBy)
        assertNull(first.script)
        assertFalse(checkNotNull(checked.script).approved)
        assertNotNull(checked.madeBy)

        val read = SessionMethods.scheduleRuns.result(history)
        assertFalse(read.more)
        assertEquals(
            listOf(RunOutcome.STARTED, RunOutcome.NO_WORK, RunOutcome.FAILED),
            read.runs.map { it.outcome },
        )
        assertEquals("work", read.runs.first().output)
        assertEquals("signal SIGTERM", read.runs.last().reason)
        assertTrue(SessionMethods.runSchedule.result(results("schedules.runNow").single()).manual)
        for (result in results("schedules.update")) SessionMethods.updateSchedule.result(result)
    }

    @Test
    fun theThreeKindsOfTimeAndBothTargets() {
        assertEquals(ScheduleTime.Once(5), read(trigger("""{"kind":"once","at":5}""")).time)
        assertEquals(
            ScheduleTime.Every(90),
            read(trigger("""{"kind":"every","minutes":90}""")).time,
        )
        assertEquals(
            ScheduleTime.Daily(listOf("09:00"), listOf("mon"), "UTC"),
            read(trigger("""{"kind":"daily","times":["09:00"],"days":["mon"],"zone":"UTC"}"""))
                .time,
        )
        val own = buildJsonObject {
            put("kind", "self")
            put("session", "s")
        }
        assertEquals(ScheduleTarget.Same("s"), read(plain.with("target", own)).target)
    }

    @Test
    fun whatThisVersionDoesNotKnowIsReadAsUnknown() {
        assertEquals(ScheduleTime.Unknown, read(trigger("""{"kind":"moon"}""")).time)
        val event = buildJsonObject { put("kind", "push") }
        assertEquals(ScheduleTime.Unknown, read(plain.with("trigger", event)).time)
        assertEquals(ScheduleTarget.Unknown, read(plain.with("target", event)).target)
        val later = history.getValue("runs").jsonArray.first().jsonObject.with("outcome", "later")
        val runs = buildJsonObject {
            put("runs", JsonArray(listOf(later, JsonObject(later - "startedAt"))))
            put("more", true)
        }
        assertEquals(
            listOf(RunOutcome.UNKNOWN),
            SessionMethods.scheduleRuns.result(runs).runs.map { it.outcome },
        )
    }

    @Test
    fun valuesOutsideTheLimitsAreRefused() {
        for (bad in
            listOf(
                plain.with("id", "short"),
                plain.with("name", "x".repeat(61)),
                plain.with("prompt", ""),
                plain.with("disabledReason", "x".repeat(501)),
                trigger("""{"kind":"every","minutes":0}"""),
                trigger("""{"kind":"daily","times":[],"days":["mon"],"zone":"UTC"}"""),
            )) assertThrows(JsonReadException::class.java) { read(bad) }
    }

    @Test
    fun callsNameTheAutomation() {
        val id = "a".repeat(22)
        assertEquals("schedules.get", getSchedule(id).method.name)
        assertEquals(buildJsonObject { put("id", id) }, deleteSchedule(id).params)
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("enabled", false)
            },
            turnSchedule(id, false).params,
        )
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("before", "b")
                put("limit", 10)
            },
            listScheduleRuns(id, "b", 10).params,
        )
        assertThrows(IllegalArgumentException::class.java) { getSchedule("other") }
    }
}
