package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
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
}
