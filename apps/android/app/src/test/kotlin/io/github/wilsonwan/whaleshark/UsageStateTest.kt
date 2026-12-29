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
    fun aNoForgetsTheOpenPeriodAndAllOtherPeriodsBeforeTheNextAnswer() = runTest {
        val (fake, source) = source("office", 5, listOf(USAGE_CHOICE))
        fake.change(fake.answers(true))
        ask(source)
        state.chooseDays(30)
        ask(source)
        assertEquals(5L, cost(source))
        assertNotNull(state.page(state.shown(listOf(source)))?.summary)

        val stale = fake.hold("usage.report")
        ask(source, refresh = true)
        fake.usage.costs(2)
        val held = fake.hold("usage.report")
        fake.change(fake.answers(false))
        assertNull(cost(source))
        testScheduler.runCurrent()
        ask(source)
        stale.complete(Unit)
        testScheduler.runCurrent()
        assertNull(cost(source))
        assertNull(state.page(state.shown(listOf(source))))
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
    fun aNoWhileAwayDropsTheLimitsAndOnlyThatComputersShareOfTheReport() = runTest {
        val (fake, office) = source("office", 5_000_000, listOf(USAGE_CHOICE))
        val (_, laptop) = source("laptop", 2_000_000)
        val all = listOf(office, laptop)
        fake.change(fake.answers(true))
        ask(office, laptop)
        assertEquals("$7.00", state.page(state.shown(all))?.summary?.cost?.whole?.amount)
        state.choose(UsageMetric.LIMITS)
        ask(office, laptop)
        assertNotNull(state.page(state.shown(all))?.limits)
        state.leave()
        fake.change(fake.answers(false))
        testScheduler.runCurrent()
        assertNull(state.shown(listOf(office)).single().answer)
        assertNotNull(state.shown(listOf(laptop)).single().answer)
        state.choose(UsageMetric.COST)
        assertNull(cost(office))
        assertEquals(2_000_000L, cost(laptop))
        assertEquals("$2.00", state.page(state.shown(all))?.summary?.cost?.whole?.amount)
        val held = fake.hold("usage.report")
        ask(office, laptop)
        assertEquals("$2.00", state.page(state.shown(all))?.summary?.cost?.whole?.amount)
        held.complete(Unit)
        testScheduler.runCurrent()
    }

    @Test
    fun aRefusalInTheLimitsReplyAlsoForgetsEarlierReports() = runTest {
        val (fake, source) = source("office", features = listOf(USAGE_CHOICE, RESET_ID))
        ask(source)
        state.choose(UsageMetric.LIMITS)
        ask(source)
        val old = fake.usage.limits.getValue("agents").jsonArray.single().jsonObject
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    old.changed {
                        put("choice", "no")
                        put("state", "missing")
                    }
                )
            }
        }
        ask(source, refresh = true)
        val shown = state.shown(listOf(source))
        val answer = shown.single().answer as UsageAnswer.Limits
        assertNull(answer.entries.single().limits)
        assertTrue(checkNotNull(state.page(shown)?.limits?.forAgent(null)).plans.isEmpty())
        state.choose(UsageMetric.COST)
        assertNull(cost(source))
    }

    @Test
    fun leavingCancelsTheOutstandingQuestionAndItsWaitForTheFirstFigures() = runTest {
        val (fake, office) = source("office", features = listOf(USAGE_CHOICE))
        val late = fake.hold("usage.sources")
        ask(office)
        assertNull(cost(office))
        state.leave()
        late.complete(Unit)
        kotlinx.coroutines.delay(1000)
        assertNull(cost(office))
        assertNull(office.sessions.outside.listed)
        assertFalse(state.loading)
        fake.usage.costs(2)
        ask(office)
        assertEquals(2L, cost(office))
        assertEquals(2, fake.params("usage.sources").size)
        assertEquals(2, fake.params("usage.report").size)
    }

    @Test
    fun aDifferentServerAtTheSameComputerCannotInheritAnAnswerOrAnOutstandingRead() = runTest {
        val (fake, source) = source("office")
        fun server(digit: String) = buildJsonObject {
            put("id", "server")
            put("kind", "machine")
            put("seq", 1)
            putJsonObject("data") {
                put("name", "Office")
                put("hostName", "office")
                put("icon", "")
                put("serverId", digit.repeat(8) + "-1111-4111-8111-111111111111")
            }
        }
        fake.change(server("1"))
        ask(source)
        val late = fake.hold("usage.report")
        ask(source, refresh = true)
        fake.change(server("2"))
        testScheduler.runCurrent()
        late.complete(Unit)
        testScheduler.runCurrent()
        assertNull(cost(source))
        assertEquals(0, state.answerCount)
        fake.usage.costs(9)
        ask(source)
        assertEquals(9L, cost(source))
        state.leave()
        fake.restart()
        testScheduler.runCurrent()
        assertNull(cost(source))
    }

    @Test
    fun newPricesReplaceAllOldPeriodsEvenWhenTheNumberOfOverridesStaysTheSame() = runTest {
        val (fake, source) = source("office", 5)
        ask(source)
        state.chooseDays(30)
        ask(source)
        val usual = fake.usage.report
        fake.usage.report = { params -> usual(params).changed { put("pricesAsOf", "2026-12-01") } }
        ask(source, refresh = true)
        assertEquals(5L, cost(source))
        state.chooseDays(7)
        assertNull(cost(source))
        ask(source)
        state.leave()
        fake.change(FakeMachine.settings("priceOverrides" to JsonArray(emptyList())))
        testScheduler.runCurrent()
        assertEquals(0, state.answerCount)
        ask(source)
        state.pricesChanged()
        assertNull(cost(source))
    }

    @Test
    fun aPriceChangeBetweenPagesDropsThePreviewAndStartsAgainAtTheFirstRow() = runTest {
        val (fake, source) = source("office")
        ask(source)
        state.chooseDays(30)
        fake.usage.costs(3_000_000, pages = 2)
        val report = fake.usage.report
        var calls = 0
        fake.usage.report = { params ->
            val page = report(params)
            if (calls++ == 0) page else page.changed { put("overridden", 1) }
        }
        fake.hold("usage.report").complete(Unit)
        val second = fake.hold("usage.report")
        ask(source)
        assertEquals(3_000_000L, cost(source))
        second.complete(Unit)
        testScheduler.runCurrent()
        assertNull(cost(source))
        assertEquals(0, state.answerCount)
        kotlinx.coroutines.delay(USAGE_SCAN_PAUSE_MS + 1)
        val answer = state.shown(listOf(source)).single().answer as UsageAnswer.Report
        assertEquals(400, answer.report.rows.size)
        assertEquals(1L, answer.report.overridden)
        assertFalse(state.loading)
        assertEquals(
            listOf(0, 200, 0, 200),
            fake.params("usage.report").drop(1).map { it.getValue("offset").jsonPrimitive.int },
        )
        state.chooseDays(7)
        assertNull(cost(source))
    }

    @Test
    fun inconsistentPricesCannotCauseEndlessReads() = runTest {
        val (fake, source) = source("office")
        fake.usage.costs(3_000_000, pages = 2)
        val report = fake.usage.report
        fake.usage.report = { params ->
            report(params).changed { put("overridden", params.getValue("offset")) }
        }
        ask(source)
        kotlinx.coroutines.delay(USAGE_SCAN_PAUSE_MS * 4)
        assertEquals(4, fake.params("usage.report").size)
        assertNull(cost(source))
        assertTrue(state.shown(listOf(source)).single().failure.orEmpty().contains("Prices"))
        assertFalse(state.loading)
    }

    @Test
    fun manySmallAnswersIncludingFailuresHaveABoundAndReuseCountsAsAVisit() = runTest {
        val (fake, source) = source("office")
        repeat(MOST_ANSWERS) { index ->
            state.agent = "agent$index"
            ask(source)
        }
        state.agent = "agent0"
        ask(source)
        state.agent = "newagent"
        fake.failNext("usage.report", "internal", "Busy")
        ask(source)
        assertEquals(MOST_ANSWERS, state.answerCount)
        state.agent = "agent1"
        assertNull(cost(source))
        state.agent = "agent0"
        assertEquals(1L, cost(source))
        assertNotNull(state.page(state.shown(listOf(source)))?.summary)
    }

    @Test
    fun aScanPublishesNumbersWhileItRunsAndCannotKeepAskingAfterLeaving() = runTest {
        val (fake, source) = source("office", 5_000_000)
        val usual = fake.usage.report
        fake.usage.report = { params -> usual(params).changed { put("scanning", true) } }
        ask(source)
        val shown = state.shown(listOf(source))
        assertTrue(shown.single().scanning)
        assertEquals("$5.00", state.page(shown)?.summary?.cost?.whole?.amount)
        val progress = UsageProgress(shown, state.page(shown), false, null)
        assertTrue(progress.partial)
        assertEquals("Reading history…", progress.message)
        state.leave()
        kotlinx.coroutines.delay(USAGE_SCAN_PAUSE_MS * 3)
        assertEquals(1, fake.params("usage.report").size)
        assertFalse(state.loading)
        fake.usage.costs(9_000_000)
        ask(source)
        assertEquals(9_000_000L, cost(source))
        assertFalse(state.shown(listOf(source)).single().scanning)
    }

    @Test
    fun aComputerWithNoUsageDoesNotHideFiguresWhileTheSumIsBeingPrepared() = runTest {
        val (fake, office) = source("office")
        fake.usage.report = {
            val idle = fake.usage.figures().changed { put("turns", 0) }
            fake.usage.report(idle, emptyList(), emptyList())
        }
        val (_, laptop) = source("laptop", 2_000_000)
        val sources = listOf(office, laptop)
        for (one in sources) {
            state.machine = one.id
            ask(office, laptop)
        }
        state.machine = null
        val shown = state.shown(sources)
        val first = state.page(shown)
        assertEquals("$2.00", first?.summary?.cost?.whole?.amount)
        assertTrue(UsageProgress(shown, first, false, null).partial)
        ask(office, laptop)
        val complete = state.page(state.shown(sources))
        assertEquals("$2.00", complete?.summary?.cost?.whole?.amount)
        assertFalse(UsageProgress(state.shown(sources), complete, false, null).partial)
    }

    @Test
    fun anEmptyScanKeepsTheLastNumbersUntilNewFiguresAreReady() = runTest {
        val (fake, office) = source("office", 3_000_000)
        ask(office)
        val sources = listOf(office)
        val first = checkNotNull(state.page(state.shown(sources)))
        fake.failNext("usage.report", "internal", "Busy")
        ask(office, refresh = true)
        assertEquals("Busy", state.shown(sources).single().failure)
        fake.usage.report = {
            val idle = fake.usage.figures().changed { put("turns", 0) }
            fake.usage.report(idle, null, emptyList(), scanning = true)
        }
        ask(office, refresh = true)
        val scanning = state.shown(sources)
        assertSame(first, state.page(scanning))
        assertNull(scanning.single().failure)
        assertEquals("Reading history…", UsageProgress(scanning, first, false, null).message)
        fake.usage.costs(4_000_000)
        kotlinx.coroutines.delay(USAGE_SCAN_PAUSE_MS + 1)
        val ready = state.shown(sources)
        val last = state.page(ready)
        assertEquals("$4.00", last?.summary?.cost?.whole?.amount)
        assertFalse(UsageProgress(ready, last, false, null).partial)
    }

    @Test
    fun theFirstPageShowsWhileMoreRowsComeAndLeavingCancelsTheRest() = runTest {
        val (fake, source) = source("office")
        fake.usage.costs(2_000_000, pages = 3)
        fake.hold("usage.report").complete(Unit)
        val second = fake.hold("usage.report")
        ask(source)
        val shown = state.shown(listOf(source))
        val page = state.page(shown)
        assertEquals("$2.00", page?.summary?.cost?.whole?.amount)
        assertEquals("Reading breakdown…", UsageProgress(shown, page, false, null).message)
        state.leave()
        second.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("usage.report").size)
        assertFalse(state.loading)
        ask(source)
        val answer = state.shown(listOf(source)).single().answer as UsageAnswer.Report
        assertEquals(600, answer.report.rows.size)
        assertEquals(5, fake.params("usage.report").size)
    }

    @Test
    fun returningAfterResetReplacesACancelledReadingRightAway() = runTest {
        val (fake, source) = source("office")
        state.choose(UsageMetric.LIMITS)
        ask(source)
        val held = fake.hold("usage.limits")
        ask(source, refresh = true)
        state.leave()
        assertFalse(state.loading)
        assertEquals(2, fake.params("usage.limits").size)
        now += 1_800_001
        ask(source)
        assertEquals(3, fake.params("usage.limits").size)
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
    fun aWaitingLimitKeepsThePreviousWindowsWithoutLettingAResetBeSpent() = runTest {
        val (fake, source) = source("office", features = listOf(RESET_ID))
        state.choose(UsageMetric.LIMITS)
        val sources = listOf(source)
        fun plan() =
            checkNotNull(state.page(state.shown(sources))?.limits?.forAgent(null)).plans.single()
        val live =
            fake.usage
                .agentLimits(
                    "codex",
                    "Pro",
                    fake.usage.window("five", "5h", 18_000_000, 30.0, 90_000),
                    banked = 1,
                )
                .changed {
                    put("spendReset", true)
                    put("resetId", "a".repeat(32))
                }
        fun limits(entry: JsonObject) = buildJsonObject { put("agents", JsonArray(listOf(entry))) }
        fake.usage.limits = limits(live)
        ask(source)
        val first = plan()
        assertNull(state.unavailable(first.plan, source))
        fake.usage.limits =
            limits(
                live.changed {
                    put("state", "waiting")
                    put("limits", JsonNull)
                    put("readAt", JsonNull)
                }
            )
        ask(source, refresh = true)
        val waiting = plan()
        assertEquals(first.plan.limits.windows, waiting.plan.limits.windows)
        assertFalse(waiting.plan.current)
        assertEquals("Updating limits…", state.unavailable(waiting.plan, source))
        state.spend(first.plan, source, first.balance.single())
        state.spend(waiting.plan, source, waiting.balance.single())
        testScheduler.runCurrent()
        assertTrue(fake.params("usage.spendReset").isEmpty())
        state.leave()
        kotlinx.coroutines.delay(USAGE_SCAN_PAUSE_MS * 2)
        assertEquals(2, fake.params("usage.limits").size)
        fake.usage.limits = limits(live)
        ask(source)
        assertTrue(plan().plan.current)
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
        state.leave()
        assertTrue(state.kept <= MOST_KEPT)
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
    fun leavingLetsAConfirmedResetFinishButWaitsUntilReturnToReadTheBalance() = runTest {
        val (fake, source) = source("office", features = listOf(RESET_ID))
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits("codex", "Pro", banked = 2).changed {
                        put("spendReset", true)
                        put("resetId", "r".repeat(32))
                    }
                )
            }
        }
        state.choose(UsageMetric.LIMITS)
        ask(source)
        val page = checkNotNull(state.page(state.shown(listOf(source))))
        val part = checkNotNull(page.limits?.forAgent(null)).plans.single()
        val held = fake.hold("usage.spendReset")
        state.spend(part.plan, source, part.balance.single())
        testScheduler.runCurrent()
        state.leave()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("usage.limits").size)
        assertEquals("Reset used.", state.notice(part.plan))
        ask(source)
        assertEquals(JsonPrimitive(true), fake.params("usage.limits").last()["refresh"])
        state.spend(part.plan, source, part.balance.single())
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
