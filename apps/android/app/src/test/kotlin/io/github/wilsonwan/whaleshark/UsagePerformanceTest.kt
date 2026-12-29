package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.UsageGroup
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedUsage
import kotlin.coroutines.CoroutineContext
import kotlin.time.measureTime
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class UsagePerformanceTest {
    private val state = UsageState { ScriptedUsage.CLOCK_START }

    private class Computer(val fake: FakeMachine, val source: UsageSource)

    private suspend fun TestScope.computer(
        id: String,
        worker: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
        ui: CoroutineScope = backgroundScope,
    ): Computer {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val sessions =
            MachineSessions(
                fake,
                id,
                ui,
                MutableStateFlow(null),
                worker,
                clock = testScheduler.timeSource,
            )
        sessions.costly = flowOf(true)
        testScheduler.runCurrent()
        return Computer(fake, UsageSource(id, id, sessions))
    }

    private fun TestScope.after(
        computer: Computer,
        ms: Long = 300,
        method: String = "usage.report",
    ) {
        val reply = computer.fake.hold(method)
        backgroundScope.launch {
            delay(ms)
            reply.complete(Unit)
        }
    }

    private fun page(sources: List<UsageSource>) = state.page(state.shown(sources))

    private suspend fun TestScope.pass(ms: Long) {
        delay(ms)
        testScheduler.runCurrent()
    }

    @Test
    fun aSecondVisitShowsTheFinishedPageBeforeThe300msRefreshEvenStarts() = runTest {
        val office = computer("office")
        val sources = listOf(office.source)
        after(office)
        val cold = testScheduler.timeSource.markNow()
        state.observe(sources)
        pass(299)
        assertNull(page(sources))
        pass(1)
        val first = checkNotNull(page(sources))
        assertEquals(300L, cold.elapsedNow().inWholeMilliseconds)
        assertEquals("$2.50", first.summary?.cost?.whole?.amount)
        state.leave()
        after(office)
        val warm = testScheduler.timeSource.markNow()
        assertSame(first, page(sources))
        state.observe(sources)
        assertSame(first, page(sources))
        assertEquals(0L, warm.elapsedNow().inWholeMilliseconds)
        pass(299)
        assertSame(first, page(sources))
        assertTrue(state.loading)
        pass(1)
        assertNotSame(first, page(sources))
        assertFalse(state.loading)
        assertEquals(2, office.fake.params("usage.report").size)
    }

    @Test
    fun aSeenPeriodGroupingAgentAndPlanAreReadyOnTheFirstFrame() = runTest {
        val office = computer("office")
        val sources = listOf(office.source)
        state.agent = "codex"
        state.by = UsageGroup.SESSION
        after(office)
        state.observe(sources)
        pass(300)
        val week = checkNotNull(page(sources))
        assertEquals("Add a test", week.summary?.cost?.rows?.single()?.label)
        state.chooseDays(30)
        after(office)
        state.observe(sources)
        pass(300)
        val month = checkNotNull(page(sources))
        state.chooseDays(7)
        val start = testScheduler.timeSource.markNow()
        assertSame(week, page(sources))
        after(office)
        state.observe(sources)
        assertSame(week, page(sources))
        assertEquals(0L, start.elapsedNow().inWholeMilliseconds)
        pass(300)
        state.chooseDays(30)
        state.by = UsageGroup.PROJECT
        state.observe(sources)
        testScheduler.runCurrent()
        assertEquals("api", page(sources)?.summary?.cost?.rows?.single()?.label)
        state.agent = null
        state.by = UsageGroup.SESSION
        assertNull(page(sources))
        state.agent = "codex"
        assertSame(month, page(sources))
        state.agent = null
        state.choose(UsageMetric.LIMITS)
        state.observe(sources)
        testScheduler.runCurrent()
        val plans = checkNotNull(page(sources))
        assertEquals(1, plans.limits?.forAgent(null)?.plans?.size)
        state.leave()
        after(office, method = "usage.limits")
        state.observe(sources)
        assertSame(plans, page(sources))
        pass(300)
        assertEquals(2, office.fake.params("usage.limits").size)
        assertEquals(
            listOf(7, 30, 7, 30),
            office.fake.params("usage.report").map { it.getValue("buckets").jsonArray.size },
        )
    }

    @Test
    fun figuresDuringTwoScansArriveTenTimesSoonerThanTheFirstFinishedReport() = runTest {
        val office = computer("office")
        val study = computer("study")
        val laptop = computer("laptop")
        val sources = listOf(laptop.source, office.source, study.source)
        for (computer in listOf(office, study)) {
            val report = computer.fake.usage.report
            computer.fake.usage.report = { params ->
                report(params).changed { put("scanning", true) }
            }
            after(computer)
            after(computer, 300 + USAGE_SCAN_PAUSE_MS + 300)
        }
        after(laptop, 3000)
        fun finished() =
            state.shown(sources).any {
                (it.answer as? UsageAnswer.Report)?.report?.scanning == false
            }
        val start = testScheduler.timeSource.markNow()
        state.observe(sources)
        pass(299)
        assertNull(page(sources))
        pass(1)
        val first = start.elapsedNow()
        val partial = checkNotNull(page(sources))
        assertEquals("$5.00", partial.summary?.cost?.whole?.amount)
        assertEquals(
            "Waiting for laptop · Reading history on office and study…",
            UsageProgress(state.shown(sources), partial, false, null).message,
        )
        assertFalse(finished())
        pass(2699)
        assertFalse(finished())
        pass(1)
        assertTrue(finished())
        assertEquals(300L, first.inWholeMilliseconds)
        assertEquals(3000L, start.elapsedNow().inWholeMilliseconds)
        assertEquals(first * 10, start.elapsedNow())
        val stillScanning = page(sources)
        assertEquals("$7.50", stillScanning?.summary?.cost?.whole?.amount)
        assertTrue(UsageProgress(state.shown(sources), stillScanning, false, null).partial)
        state.leave()
    }

    @Test
    fun theFirstFiguresTake300msWhenOneOfThreeComputersNeedsThreeSeconds() = runTest {
        val office = computer("office")
        val study = computer("study")
        val laptop = computer("laptop")
        val sources = listOf(laptop.source, office.source, study.source)
        after(laptop, 3000)
        after(office)
        after(study)
        val start = testScheduler.timeSource.markNow()
        state.observe(sources)
        pass(299)
        assertNull(page(sources))
        pass(1)
        val partial = checkNotNull(page(sources))
        assertEquals("$5.00", partial.summary?.cost?.whole?.amount)
        val progress = UsageProgress(state.shown(sources), partial, false, null)
        assertTrue(progress.partial)
        assertEquals("Waiting for laptop…", progress.message)
        val first = start.elapsedNow()
        pass(2699)
        assertSame(partial, page(sources))
        pass(1)
        val full = checkNotNull(page(sources))
        assertEquals("$7.50", full.summary?.cost?.whole?.amount)
        assertEquals(300L, first.inWholeMilliseconds)
        assertEquals(3000L, start.elapsedNow().inWholeMilliseconds)
        assertTrue(first * 10 <= start.elapsedNow())
        val done = UsageProgress(state.shown(sources), full, false, null)
        assertFalse(done.partial)
        assertNull(done.message)
        for (source in sources) {
            state.machine = source.id
            assertEquals("$2.50", page(sources)?.summary?.cost?.whole?.amount)
        }
        state.machine = null
        state.leave()
        assertSame(full, page(sources))
    }

    private class TimedDispatcher(private val dispatcher: CoroutineDispatcher) :
        CoroutineDispatcher() {
        var running = false
        var runs = 0
        var nanos = 0L
        var onTurn: () -> Unit = {}

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            dispatcher.dispatch(context) {
                running = true
                runs++
                try {
                    nanos +=
                        measureTime {
                            block.run()
                            onTurn()
                        }
                            .inWholeNanoseconds
                } finally {
                    running = false
                }
            }
        }
    }

    @Test
    fun twoThousandRowsArePreparedOnTheWorkerForBothMetrics() = runTest {
        val worker = TimedDispatcher(StandardTestDispatcher(testScheduler))
        val drawing = TimedDispatcher(StandardTestDispatcher(testScheduler))
        val office = computer("office", worker, backgroundScope + drawing)
        val sources = listOf(office.source)
        val usage = office.fake.usage
        val figures = usage.figures(input = 2_001_000, cost = 20_010_000_000L)
        usage.report = { params ->
            val offset = params.getValue("offset").jsonPrimitive.int
            val rows =
                List(200) { index ->
                    val id = offset + index
                    usage.figures(input = 2000L - id, cost = (id + 1L) * 10_000).changed {
                        put("agent", "codex")
                        put("model", "model-$id")
                    }
                }
            usage.report(figures, listOf("codex" to List(7) { 100L to 100L }), rows).changed {
                if (offset < 1800) put("next", offset + 200)
            }
        }
        var names = 0
        val labels =
            UsageLabels(
                object : Map<String, String> by emptyMap() {
                    override fun get(key: String): String {
                        assertTrue(worker.running)
                        names++
                        return "Lamp"
                    }
                }
            )
        after(office)
        state.observe(sources, labels = labels)
        pass(299)
        assertNull(page(sources))
        val publications = mutableListOf<Pair<Int, Boolean>>()
        var displayed: UsageSummary? = null
        var amounts = emptyList<String>()
        drawing.onTurn = {
            val shown = state.shown(sources)
            val page = state.page(shown)
            if (page?.summary != null && page.summary !== displayed) {
                val answer = shown.single().answer as UsageAnswer.Report
                val progress = UsageProgress(shown, page, false, null)
                publications += answer.report.rows.size to progress.partial
                displayed = page.summary
                amounts = page.summary.cost.rows.map { it.amount }
            }
        }
        val start = drawing.nanos
        pass(1)
        val elapsed = drawing.nanos - start
        drawing.onTurn = {}
        assertEquals(listOf(200 to true, 2000 to false), publications)
        assertTrue(elapsed > 0)
        println("Usage, 2,000 rows, drawing dispatcher receipt through publication in ns: $elapsed")
        val answer = state.shown(sources).single().answer as UsageAnswer.Report
        assertEquals(2000, answer.report.rows.size)
        assertEquals(10, office.fake.params("usage.report").size)
        val summary = checkNotNull(displayed)
        assertSame(summary, page(sources)?.summary)
        assertEquals("model-1999", summary.cost.rows.first().label)
        assertEquals("$20.00", summary.cost.rows.first().amount)
        assertEquals("model-0", summary.tokens.rows.first().label)
        assertEquals(100, summary.cost.rows.map { it.key }.distinct().size)
        assertTrue(names > 0)
        assertTrue(summary.tokens.days.first().spoken.contains("Lamp"))
        val prepared = worker.runs
        repeat(10) {
            state.choose(if (it % 2 == 0) UsageMetric.TOKENS else UsageMetric.COST)
            state.observe(sources, labels = labels)
            testScheduler.runCurrent()
            assertSame(summary, page(sources)?.summary)
        }
        assertEquals(prepared, worker.runs)
        assertEquals(10, office.fake.params("usage.report").size)
        assertEquals(
            answer.report.rows.takeLast(100).asReversed().map { amount(it.figures, false) },
            amounts,
        )
    }
}
