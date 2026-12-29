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

    private fun into(delivery: String?) = buildJsonObject {
        put("kind", "self")
        put("session", "s")
        if (delivery != null) put("delivery", delivery)
    }

    @Test
    fun theWayIntoOneSessionComesBackAsItWasAndWaitingIsTheSameSaidOrNot() {
        for ((wire, delivery) in
            listOf(
                null to null,
                "queue" to null,
                "steer" to ScheduleDelivery.STEER,
                "fresh" to ScheduleDelivery.FRESH,
            )) {
            val schedule = read(plain.with("target", into(wire)))
            assertTrue(schedule.known)
            assertEquals(ScheduleTarget.Same("s", delivery), schedule.target)
            assertEquals(
                into(wire.takeUnless { it == "queue" }),
                schedule.plan.json()["target"],
            )
        }
        val later = read(plain.with("target", into("later")))
        assertFalse(later.known)
        assertEquals(ScheduleTarget.Unknown, later.target)
    }

    @Test
    fun goingBackToWaitingIsSentAndWaitingAsBeforeIsNot() {
        val waits = ScheduleTarget.Same("s", ScheduleDelivery.QUEUE)
        fun change(from: String?, to: ScheduleTarget) =
            read(plain.with("target", into(from))).let {
                changeSchedule(it, it.plan.copy(target = to))
            }
        assertNull(change(null, waits))
        assertNull(change("steer", ScheduleTarget.Same("s", ScheduleDelivery.STEER)))
        for (from in listOf("steer", "fresh")) assertEquals(
            into("queue"),
            change(from, waits)?.params?.get("target"),
        )
        assertNotNull(change(null, ScheduleTarget.Same("other", ScheduleDelivery.QUEUE)))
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

    @Test
    fun aPlanIsSentAsTheDesktopSendsIt() {
        for (params in methods.obj("schedules.create").objects("params")) {
            val sent =
                read(
                    JsonObject(
                        plain +
                            (params - "script") +
                            ("check" to
                                (params["script"]?.let {
                                    buildJsonObject {
                                        put("script", it)
                                        put("approved", true)
                                    }
                                } ?: JsonNull))
                    )
                )
            assertTrue(sent.known)
            val call = createSchedule(sent.plan)
            assertEquals("schedules.create", call.method.name)
            assertEquals(params, JsonObject(call.params.filterValues { it !is JsonNull }))
        }
    }

    @Test
    fun onlyWhatChangedIsSentWithTheReadingItCameFrom() {
        val from = read(plain)
        assertNull(changeSchedule(from, from.plan))
        val call =
            checkNotNull(
                changeSchedule(from, from.plan.copy(name = "New", time = ScheduleTime.Once(5)))
            )
        assertEquals(setOf("id", "name", "trigger", "ifUpdatedAt"), call.params.keys)
        assertEquals(JsonPrimitive(from.updatedAt), call.params["ifUpdatedAt"])
        assertEquals(
            JsonNull,
            changeSchedule(from.copy(script = ScheduleScript("x", true)), from.plan)
                ?.params
                ?.get("script"),
        )
    }

    @Test
    fun everyPartOfATargetComesBackAsItWas() {
        val target =
            """{"kind":"new","project":"p","agent":"a","mode":"ask","model":"m","thinkingLevel":"high","fast":true,"ultracode":true,"worktree":{"base":{"kind":"remote","remote":"origin","branch":"main","fetch":false},"hint":"fix"}}"""
        val json = Json.parseToJsonElement(target).jsonObject
        val schedule = read(plain.with("target", json))
        assertTrue(schedule.known)
        assertEquals(json, schedule.plan.json()["target"])
    }

    @Test
    fun anAutomationWithAnUnknownPartIsNotKnown() {
        fun target(text: String) = plain.with("target", Json.parseToJsonElement(text))
        assertTrue(read(plain).known)
        for (later in
            listOf(
                plain.with("retries", JsonPrimitive(3)),
                trigger("""{"kind":"moon"}"""),
                trigger("""{"kind":"every","minutes":60,"until":5}"""),
                trigger("""{"kind":"daily","times":["09:00"],"days":["holiday"],"zone":"UTC"}"""),
                target("""{"kind":"push"}"""),
                target("""{"kind":"self","session":"s","quiet":true}"""),
                target("""{"kind":"new","project":"p","agent":"a","mode":"plan"}"""),
                target(
                    """{"kind":"new","project":"p","agent":"a","worktree":{"base":{"kind":"tag"}}}"""
                ),
            )) assertFalse("$later", read(later).known)
    }

    @Test
    fun theNextTimesAreThoseOfTheServer() {
        val examples = ExportedExamples.root.objects("nextTimes")
        assertTrue(examples.size > 4)
        for (example in examples) {
            val time = read(trigger(example.getValue("time").toString())).time
            assertEquals(
                "$time",
                example.getValue("next").jsonArray.map { it.jsonPrimitive.long },
                time.next(example.getValue("now").jsonPrimitive.long, 3),
            )
        }
    }
}
