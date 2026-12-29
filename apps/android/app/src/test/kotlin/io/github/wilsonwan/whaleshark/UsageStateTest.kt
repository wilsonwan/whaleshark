package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.RESET_ID
import io.github.wilsonwan.whaleshark.protocol.USAGE_CHOICE
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedUsage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class UsageStateTest {
    private var now = ScriptedUsage.CLOCK_START
    private val state = UsageState { now }

    private suspend fun TestScope.source(
        id: String,
        micros: Long = 1,
        features: List<String> = emptyList(),
    ): Pair<FakeMachine, UsageSource> {
        val fake = FakeMachine(backgroundScope)
        fake.features = features
        fake.usage.costs(micros)
        fake.connect()
        val sessions =
            MachineSessions(
                fake,
                id,
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        testScheduler.runCurrent()
        return fake to UsageSource(id, id, sessions)
    }

    /** Every read costs [micros] and has [pages] pages of 200 rows, or one row with none. */
    private fun ScriptedUsage.costs(micros: Long, pages: Int = 0) {
        val figures = figures(cost = micros)
        report = { params ->
            val offset = params["offset"]?.jsonPrimitive?.int ?: 0
            val rows =
                List(if (pages == 0) 1 else 200) {
                    figures.changed {
                        put("agent", "codex")
                        put("model", "m${offset + it}")
                    }
                }
            val trend = if (offset == 0) listOf("codex" to List(7) { 1L to micros }) else null
            report(figures, trend, rows).changed {
                if (offset + 200 < pages * 200) put("next", offset + 200)
            }
        }
    }

    private fun cost(source: UsageSource) =
        state
            .shown(listOf(source))
            .single()
            .let { it.answer as? UsageAnswer.Report }
            ?.report
            ?.totals
            ?.costMicros
            ?.toLong()

    private fun TestScope.ask(vararg sources: UsageSource, refresh: Boolean = false) {
        state.observe(sources.toList(), refresh)
        testScheduler.runCurrent()
    }

    private fun FakeMachine.answers(codex: Boolean) =
        FakeMachine.settings("usageSources" to buildJsonObject { put("codex", codex) })

    @Test
    fun aNoForgetsWhatWasReadForOtherPeriods() = runTest {
        val (fake, source) = source("office", 5, listOf(USAGE_CHOICE))
        fake.change(fake.answers(true))
        ask(source)
        state.chooseDays(30)
        ask(source)
        assertEquals(5L, cost(source))

        fake.usage.costs(2)
        val held = fake.hold("usage.report")
        fake.change(fake.answers(false))
        testScheduler.runCurrent()
        ask(source)
        assertEquals(5L, cost(source))
        state.chooseDays(7)
        assertNull(cost(source))
        val week = fake.hold("usage.report")
        ask(source)
        state.chooseDays(30)
        assertNull(cost(source))
        held.complete(Unit)
        week.complete(Unit)
        ask(source)
        testScheduler.runCurrent()
        assertEquals(2L, cost(source))
        state.chooseDays(7)
        ask(source)
        assertEquals(2L, cost(source))
    }

    @Test
    fun aFailedReadingAfterANoKeepsNoOldNumber() = runTest {
        val (fake, source) = source("office", 5, listOf(USAGE_CHOICE))
        fake.change(fake.answers(true))
        ask(source)
        fake.failNext("usage.report", "internal", "Busy")
        fake.change(fake.answers(false))
        testScheduler.runCurrent()
        ask(source)
        val shown = state.shown(listOf(source)).single()
        assertNull(shown.answer)
        assertEquals("Busy", shown.failure)
    }

    @Test
    fun returningAfterResetRetriesAnOutstandingReading() = runTest {
        val (fake, source) = source("office")
        state.choose(UsageMetric.LIMITS)
        ask(source)
        val held = fake.hold("usage.limits")
        ask(source, refresh = true)
        state.leave()
        now += 1_800_001
        ask(source)
        assertEquals(2, fake.params("usage.limits").size)
        held.complete(Unit)
        kotlinx.coroutines.delay(5000)
        assertEquals(3, fake.params("usage.limits").size)
        assertFalse(state.loading)
    }

    @Test
    fun aFirstReadingWithNoLimitsYetIsRetried() = runTest {
        val (fake, source) = source("office")
        val ready = fake.usage.limits
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits("claudecode", null).changed {
                        put("state", "waiting")
                        put("limits", JsonNull)
                        put("readAt", JsonNull)
                        put("spendReset", true)
                    }
                )
            }
        }
        state.choose(UsageMetric.LIMITS)
        ask(source)
        fun entry() =
            (state.shown(listOf(source)).single().answer as UsageAnswer.Limits).entries.single()
        assertNull(entry().limits)
        fake.usage.limits = ready
        kotlinx.coroutines.delay(2_000)
        assertEquals("max", entry().limits?.plan)
        assertFalse(state.loading)
    }

    @Test
    fun laterPagesKeepTheGraphFromTheFirstPage() = runTest {
        val (fake, source) = source("office")
        fake.usage.costs(1, pages = 2)
        ask(source)
        val answer = state.shown(listOf(source)).single().answer as UsageAnswer.Report
        assertEquals(400, answer.report.rows.size)
        assertNull(answer.report.next)
        assertEquals(List(7) { 1L }, answer.report.trend?.single()?.tokens?.map { it.toLong() })
    }

    @Test
    fun aLateOldAnswerDoesNotReplaceANewerOne() = runTest {
        val (fake, source) = source("a")
        val old = fake.hold("usage.report")
        ask(source)
        fake.usage.costs(2)
        ask(source, refresh = true)
        assertEquals(2L, cost(source))
        old.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2L, cost(source))
        assertFalse(state.loading)
    }

    @Test
    fun onlyTheConnectionThatCameBackIsAskedAgain() = runTest {
        val (steady, office) = source("office")
        val (dropping, laptop) = source("laptop")
        ask(office, laptop)
        dropping.drop()
        ask(office, laptop)
        val dropped = state.shown(listOf(office, laptop))
        assertEquals(listOf(true, false), dropped.map { it.current })
        assertEquals(1L, cost(laptop))

        dropping.usage.costs(5)
        val held = dropping.hold("usage.report")
        dropping.connect()
        ask(office, laptop)
        assertEquals(1L, cost(laptop))
        assertFalse(state.shown(listOf(laptop)).single().current)
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(5L, cost(laptop))
        assertTrue(state.shown(listOf(laptop)).single().current)
        assertEquals(1, steady.params("usage.report").size)
    }

    @Test
    fun aSlowConnectionDoesNotHoldBackTheOthers() = runTest {
        val (slow, laptop) = source("laptop")
        val (_, office) = source("office", 3)
        slow.hold("usage.report")
        ask(laptop, office)
        assertNull(cost(laptop))
        assertEquals(3L, cost(office))
        assertTrue(state.loading)
    }

    @Test
    fun aRemovedConnectionLosesItsNumbersEvenWhileReading() = runTest {
        val (fake, source) = source("a")
        val (_, other) = source("b")
        ask(source, other)
        val held = fake.hold("usage.report")
        ask(source, other, refresh = true)
        state.machine = "a"
        state.keepOnly(mapOf("b" to other.sessions))
        held.complete(Unit)
        testScheduler.runCurrent()
        assertNull(cost(source))
        assertNull(state.machine)
        assertEquals(1L, cost(other))
    }

    @Test
    fun theLeastRecentAnswersGoWhenTooMuchIsKept() = runTest {
        val (fake, source) = source("a")
        fake.usage.costs(1, pages = 9)
        for (agent in usageAgents) {
            state.agent = agent
            ask(source)
            assertEquals(1L, cost(source))
            assertTrue(state.kept <= MOST_KEPT)
        }
        state.agent = usageAgents.first()
        assertNull(cost(source))
        state.agent = usageAgents.toList()[usageAgents.size - 2]
        assertEquals(1L, cost(source))
    }

    @Test
    fun aQuestionOnThePageIsNeverDroppedForSpace() = runTest {
        val sources =
            List(7) { i ->
                source("m$i").also { it.first.usage.costs(1, pages = 9) }.second
            }
        ask(*sources.toTypedArray())
        assertTrue(sources.all { cost(it) == 1L })
    }

    @Test
    fun comingBackToThePageAsksAgain() = runTest {
        val (fake, source) = source("a")
        ask(source)
        ask(source)
        assertEquals(1, fake.params("usage.report").size)
        state.leave()
        ask(source)
        assertEquals(2, fake.params("usage.report").size)
    }

    @Test
    fun amountsOfAnEarlierReadingLandOnTheirOwnDays() {
        val day = 86_400_000L
        val buckets = List(7) { it * day }
        assertEquals(0, buckets.nearest(5))
        assertEquals(1, buckets.nearest(day - 5))
        assertNull(buckets.nearest(-day))
        assertNull(emptyList<Long>().nearest(0))
    }

    @Test
    fun twoConfirmCallbacksAndALateCallbackSendOnlyOnce() = runTest {
        val (fake, source) = source("office", features = listOf(RESET_ID))
        fun balance(id: String) {
            fake.usage.limits = buildJsonObject {
                putJsonArray("agents") {
                    add(
                        fake.usage.agentLimits("codex", "Pro", banked = 3).changed {
                            put("spendReset", true)
                            put("resetId", id.repeat(32))
                        }
                    )
                }
            }
        }
        balance("a")
        state.choose(UsageMetric.LIMITS)
        ask(source)
        val answer = state.shown(listOf(source)).single().answer as UsageAnswer.Limits
        val entry = answer.entries.single()
        val plan = accounts(listOf(Reading(source.id, source.name, entry))).single()
        val credit = credits(plan, now).single()
        val held = fake.hold("usage.spendReset")
        repeat(2) { state.spend(plan, source, credit) }
        testScheduler.runCurrent()
        assertEquals(1, fake.params("usage.spendReset").size)
        balance("b")
        held.complete(Unit)
        testScheduler.runCurrent()
        state.spend(plan, source, credit)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("usage.spendReset").size)
    }

    @Test
    fun amountTiesUseDisplayNamesAndDoNotChangeChartOrder() {
        val lines =
            listOf(
                "grok" to listOf(0.1, 0.2),
                "copilot" to listOf(0.3, 0.0),
                "codex" to listOf(0.4, 0.0),
            )
        val names = lines.map { it.first }
        assertEquals(
            listOf("codex", "copilot", "grok"),
            agentAmounts(lines, null, false).map { it.first },
        )
        assertEquals(
            listOf("grok", "codex", "copilot"),
            agentAmounts(lines, 1, false).map { it.first },
        )
        assertEquals(names, lines.map { it.first })
    }
}
