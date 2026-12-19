package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class UsageScreenTest : ShellFixture() {
    private suspend fun TestScope.usage(prepare: FakeMachine.() -> Unit = {}): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        tap("place-USAGE")
        settle()
        return fake
    }

    private fun TestScope.settle() {
        repeat(4) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
    }

    private fun FakeMachine.lastReport() = params("usage.report").last()

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun holds(tag: String, value: String) =
        compose
            .onNode(
                hasTestTag(tag) and hasAnyDescendant(hasText(value, substring = true)),
                useUnmergedTree = true,
            )
            .assertExists()

    @Test
    fun costChartDayBreakdownAndFilter() = runTest {
        val fake = usage()
        awaitTag("usage-total")
        tag("usage-total").assertTextEquals("$2.50")
        text("Estimated API cost").assertExists()
        assertEquals(7, fake.lastReport().getValue("buckets").jsonArray.size)
        assertEquals("model", fake.lastReport().getValue("by").jsonPrimitive.content)
        assertEquals("all", fake.lastReport().getValue("scope").jsonPrimitive.content)

        tap("usage-day-6")
        text("Estimated API cost, ").assertExists()
        tag("usage-day-6").assertIsSelected()
        tag("usage-whole-range").assertExists()
        tap("usage-day-6")
        tag("usage-whole-range").assertDoesNotExist()
        tap("usage-day-0")
        tap("usage-whole-range")
        tag("usage-day-0").assertIsNotSelected()

        tag("usage-main").performScrollToNode(hasTestTag("usage-breakdown"))
        tag("usage-main").performScrollToNode(hasTestTag("usage-row-0"))
        holds("usage-row-0", "opus")
        tag("usage-main").performScrollToNode(hasTestTag("usage-by"))
        tap("usage-by")
        tap("usage-by-session")
        settle()
        assertEquals("session", fake.lastReport().getValue("by").jsonPrimitive.content)
        tag("usage-main").performScrollToNode(hasTestTag("usage-row-0"))
        holds("usage-row-0", "Add a test")

        tap("usage-filter")
        tap("usage-agent-codex")
        settle()
        assertEquals("codex", fake.lastReport().getValue("agent").jsonPrimitive.content)
        tap("usage-agent-all")
        settle()
        assertFalse("agent" in fake.lastReport())
        dismissSheet("Show usage for")

        tag("usage-main").performScrollToIndex(0)
        tap("usage-range-30")
        settle()
        assertEquals(30, fake.lastReport().getValue("buckets").jsonArray.size)
        tap("usage-tokens")
        settle()
        awaitTag("usage-total")
        tag("usage-total").assertTextEquals("9.5K")
        text("Tokens processed").assertExists()
    }

    @Test
    fun limitsShowWhatIsLeftAndWhenItResets() = runTest {
        val now = System.currentTimeMillis()
        usage {
            usage.limits = buildJsonObject {
                putJsonArray("agents") {
                    add(
                        usage.agentLimits(
                            "claudecode",
                            "max",
                            usage.window("five", "5h", 18_000_000, 40.0, 7_500_000, from = now),
                            usage.window("week", "Weekly", 604_800_000, 90.5, null, from = now),
                        )
                    )
                }
            }
        }
        tap("usage-limits")
        settle()
        awaitTag("usage-plan-claudecode")
        text("60% left").assertExists()
        text("Resets in 2h").assertExists()
        text("9.5% left").assertExists()
        holds("usage-plan-claudecode", "office")
    }

    @Test
    fun anOldServerSaysItCannotReportUsage() = runTest {
        usage { usage.supported = false }
        compose.waitUntil(10000) {
            compose
                .onAllNodesWithText("The server is too old for usage reports", substring = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag("usage-total").assertDoesNotExist()
    }

    private fun ScriptedUsage.costs(micros: Long) {
        val usual = report
        report = { params ->
            usual(params).changed { put("totals", figures(cost = micros)) }
        }
    }

    private fun total(value: String) = tag("usage-total").assertTextEquals(value)

    @Test
    fun pullingDownRefreshesReportsAndPlanLimits() = runTest {
        val fake = usage()
        awaitTag("usage-total")
        fake.usage.costs(9_000_000)
        tag("usage-main").performTouchInput { swipeDown() }
        settle()
        total("$9.00")

        tap("usage-limits")
        settle()
        val before = fake.params("usage.limits").size
        tag("usage-plans").performTouchInput { swipeDown() }
        settle()
        val requests = fake.params("usage.limits")
        assertEquals(before + 1, requests.size)
        assertEquals(JsonPrimitive(true), requests.last()["refresh"])
    }

    @Test
    fun theNumbersStayWhileTheyAreReadAgain() = runTest {
        val fake = usage()
        awaitTag("usage-total")
        tag("usage-reading").assertDoesNotExist()
        val top = tag("usage-headline").getBoundsInRoot()
        fake.usage.costs(9_000_000)
        val held = fake.hold("usage.report")
        tap("usage-refresh")
        settle()
        total("$2.50")
        tag("usage-reading").assertExists()
        assertEquals(top, tag("usage-headline").getBoundsInRoot())
        held.complete(Unit)
        settle()
        total("$9.00")
        tag("usage-reading").assertDoesNotExist()

        val again = fake.hold("usage.report")
        tap("place-SESSIONS")
        settle()
        tap("place-USAGE")
        settle()
        total("$9.00")
        tag("usage-reading").assertExists()
        again.complete(Unit)
        settle()
        tag("usage-reading").assertDoesNotExist()
    }

    @Test
    fun eachQuestionKeepsItsOwnAnswer() = runTest {
        val fake = usage()
        awaitTag("usage-total")
        fake.usage.costs(30_000_000)
        val first = fake.hold("usage.report")
        tap("usage-range-30")
        settle()
        tag("usage-total").assertDoesNotExist()
        tag("usage-status").assertTextEquals("Reading usage…")
        first.complete(Unit)
        settle()
        total("$30.00")

        fake.usage.costs(7_000_000)
        val again = fake.hold("usage.report")
        tap("usage-range-7")
        settle()
        total("$2.50")
        tag("usage-day-6").assertExists()
        tag("usage-day-7").assertDoesNotExist()
        again.complete(Unit)
        settle()
        total("$7.00")

        tap("usage-limits")
        settle()
        awaitTag("usage-plan-claudecode")
        val limits = fake.hold("usage.limits")
        tap("usage-cost")
        settle()
        tap("usage-limits")
        settle()
        tag("usage-plan-claudecode").assertExists()
        limits.complete(Unit)
    }

    @Test
    fun aFailedReadKeepsTheNumbersAndSaysWhenTheyAreFrom() = runTest {
        val fake = usage()
        awaitTag("usage-total")
        fake.failNext("usage.report", "internal", "The history is locked")
        tap("usage-refresh")
        settle()
        total("$2.50")
        text("office · The history is locked · Numbers from ").assertExists()
        tap("usage-refresh")
        settle()
        text("The history is locked").assertDoesNotExist()
        text("Numbers from").assertDoesNotExist()
    }

    @Test
    fun aDroppedConnectionKeepsItsNumbersMarkedAsNotCurrent() = runTest {
        val fake = usage()
        awaitTag("usage-total")
        tap("usage-limits")
        settle()
        awaitTag("usage-plan-claudecode")
        text("Previous reading").assertDoesNotExist()
        fake.drop()
        settle()
        text("office · Not up to date · Numbers from ").assertExists()
        text("Previous reading").assertExists()
        tap("usage-cost")
        settle()
        total("$2.50")
        text("office · Not up to date · Numbers from ").assertExists()
        tap("usage-range-90")
        settle()
        tag("usage-status").assertTextEquals("Not connected")
        tap("usage-range-7")
        fake.connect()
        settle()
        total("$2.50")
        text("Not up to date").assertDoesNotExist()
    }

    @Test
    fun theTotalSaysWhichConnectionItLeavesOut() = runTest {
        val machines =
            listOf("m", "n").associateWith {
                FakeMachine(backgroundScope).apply { connect() }
            }
        app.sessions = { connection, project ->
            MachineSessions(
                machines.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        }
        val entries =
            listOf("m" to "office", "n" to "laptop").map { (id, name) ->
                MachineEntry(id, name, "sam", listOf(Address("$name.example", 22)))
            }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        val current = shell
        runBlocking { current.load() }
        awaitTag("filter")
        tap("place-USAGE")
        settle()
        total("$5.00")
        machines.getValue("n").drop()
        settle()
        total("$5.00")
        text("laptop · Not up to date · Numbers from ").assertExists()
        tap("usage-range-30")
        settle()
        total("$2.50")
        text("laptop · Not connected").assertExists()
        tap("usage-range-7")
        settle()
        total("$5.00")

        val removal =
            CoroutineScope(Dispatchers.Main).launch {
                current.edit(entries.last(), null, emptyMap())
            }
        compose.waitUntil(10000) {
            compose.waitForIdle()
            removal.isCompleted
        }
        settle()
        total("$2.50")
        text("laptop").assertDoesNotExist()
    }
}
