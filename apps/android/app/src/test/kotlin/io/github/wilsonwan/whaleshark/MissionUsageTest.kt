package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.protocol.MISSION_USAGE
import io.github.wilsonwan.whaleshark.protocol.SessionContext
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import java.math.BigInteger
import java.time.LocalDateTime
import java.time.ZoneOffset
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MissionUsageTest : ProjectChatFixture() {
    private fun figures(input: Long, output: Long = 0, cacheRead: Long = 0, cacheWrite: Long = 0) =
        buildJsonObject {
            put("input", input)
            put("output", output)
            put("cacheRead", cacheRead)
            put("cacheWrite", cacheWrite)
            put("turns", 1)
            put("reportedCostMicros", 0)
            put("estimatedCostMicros", 0)
            put("cacheSavingsMicros", 0)
            put("cacheHitRate", JsonNull)
            put("priced", "estimated")
            put("unpricedTokens", 0)
        }

    private fun share(input: Long) =
        JsonObject(figures(input) + ("models" to JsonArray(emptyList())))

    private fun row(name: String, title: String, session: String?, input: Long) =
        JsonObject(
            share(input) +
                buildJsonObject {
                    put("id", id(name))
                    put("title", title)
                    put("session", session)
                }
        )

    private fun report(
        threads: List<JsonObject>,
        coordinator: Long = 100_000,
        others: Long? = null,
    ): JsonObject {
        val all =
            coordinator + (others ?: 0) + threads.sumOf { it.getValue("input").jsonPrimitive.long }
        return buildJsonObject {
            put("totals", figures(all))
            put("coordinator", share(coordinator))
            put("threads", JsonArray(threads))
            put("others", others?.let { figures(it) } ?: JsonNull)
            put("pricesAsOf", "2026-12-01")
            put("overridden", 0)
        }
    }

    private val usual =
        listOf(row("cart", cart.second, "one", 890_000), row("pay", pay.second, null, 6000))

    private suspend fun TestScope.openWith(
        threads: List<JsonObject> = usual,
        others: Long? = null,
        chat: JsonObject = member("chat"),
        more: suspend FakeMachine.() -> Unit = {},
    ) =
        open(chat = chat) {
            features += MISSION_USAGE
            answers("missions.usage") { params ->
                val thread = params["thread"]
                report(threads, others = others).let { whole ->
                    if (thread == null) whole
                    else
                        JsonObject(
                            whole + ("threads" to JsonArray(threads.filter { it["id"] == thread }))
                        )
                }
            }
            shop(
                parts =
                    listOf(
                        part("cart", cart.second, "done", session = "one", pulls = listOf(4, 5)),
                        part("pay", pay.second, "working", session = "two"),
                    )
            )
            more()
        }

    private fun TestScope.openPage() {
        go("place-MISSIONS", "project-${id("shop")}", "project-overview")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("overview")))
            .performClick()
        settle()
        go("project-usage")
    }

    private fun texts(name: String) =
        tag(name).fetchSemanticsNode().config[SemanticsProperties.Text].map { it.text }

    @Test
    fun thePageShowsWhatEachThreadUsed() = runTest {
        openWith()
        openPage()
        compose.onNodeWithTag("project-tokens", useUnmergedTree = true).assertTextEquals("996K")
        assertEquals(listOf("Coordinator", "100K", "10%"), texts("used-coordinator"))
        assertEquals(
            listOf(cart.second, "2 pull requests", "890K", "89%"),
            texts("used-${id("cart")}"),
        )
        assertEquals(listOf(pay.second, "6K", "1%"), texts("used-${id("pay")}"))
        tag("used-${id("pay")}").assertHasNoClickAction()
        tag("used-${id("cart")}").assertHeightIsAtLeast(48.dp)
        go("used-${id("cart")}")
        gone("project-usage-page")
        tag("conversation").assertExists()
    }

    @Test
    fun theTokenBarNamesEachCountInProjectOrder() = runTest {
        val counts = figures(input = 11, output = 22, cacheRead = 33, cacheWrite = 44)
        val totals = "totals" to counts
        val coordinator = "coordinator" to JsonObject(share(0) + counts)
        openWith(emptyList()) {
            answers("missions.usage") { JsonObject(report(emptyList()) + totals + coordinator) }
        }
        openPage()
        val kinds =
            compose
                .onAllNodes(
                    hasText("Input") or
                        hasText("Output") or
                        hasText("Cache write") or
                        hasText("Cache read")
                )
                .fetchSemanticsNodes()
                .map { node -> node.config[SemanticsProperties.Text].map { it.text } }
        assertEquals(
            listOf(
                listOf("Input", "11"),
                listOf("Output", "22"),
                listOf("Cache write", "44"),
                listOf("Cache read", "33"),
            ),
            kinds,
        )
    }

    @Test
    fun fiveRowsAndThenTheRest() = runTest {
        openWith(
            (1..7).map { row("t$it", "Thread $it", null, 900L - it) },
            others = 12,
        )
        openPage()
        tag("used-${id("t4")}").assertExists()
        gone("used-${id("t5")}")
        tag("project-usage-more").performScrollTo().assertTextEquals("Show 4 more")
        go("project-usage-more")
        tag("used-${id("t7")}").assertExists()
        assertEquals("Threads that are not in the plan any more", texts("used-others").first())
        tag("project-usage-more").assertTextEquals("Show fewer")
    }

    @Test
    fun aProjectThatUsedNothing() = runTest {
        openWith(emptyList()) { answers("missions.usage") { report(emptyList(), coordinator = 0) } }
        openPage()
        compose.onNodeWithTag("project-tokens", useUnmergedTree = true).assertTextEquals("0")
        assertEquals(
            listOf("Coordinator", "0"),
            texts("used-coordinator").filter { it.isNotEmpty() },
        )
        compose.onNodeWithText("No thread has used anything yet.").assertExists()
    }

    @Test
    fun aFailureCanBeTriedAgain() = runTest {
        val fake = openWith()
        fake.failNext("missions.usage", "timed_out", "It could not be read within 5 seconds.")
        openPage()
        compose.onNodeWithText("Threads done").assertExists()
        compose.onNodeWithText("It could not be read within 5 seconds.").assertExists()
        go("project-usage-retry")
        tag("used-coordinator").assertExists()
    }

    @Test
    fun aSlowRetryCanShowANewFailureAndBeTriedAgain() = runTest {
        val fake = openWith()
        fake.failNext("missions.usage", "timed_out", "That took too long.")
        openPage()
        fake.failNext("missions.usage", "busy", "The report is busy.")
        val retry = fake.hold("missions.usage")
        go("project-usage-retry")
        assertEquals(2, fake.params("missions.usage").size)
        gone("project-usage-retry")
        tag("project-usage-loading").assertExists()
        retry.complete(Unit)
        settle()
        gone("project-usage-loading")
        compose.onNodeWithText("The report is busy.").assertExists()
        go("project-usage-retry")
        tag("used-coordinator").assertExists()
    }

    @Test
    fun theCountsAreReadyWhileTheReportIsOnItsWay() = runTest {
        val fake = openWith()
        val answer = fake.hold("missions.usage")
        openPage()
        compose.onNodeWithText("Threads done").assertExists()
        tag("project-usage-loading").assertExists()
        answer.complete(Unit)
        settle()
        tag("used-coordinator").assertExists()
        gone("project-usage-loading")
        fake.drop()
        settle()
        tag("used-coordinator").assertExists()
    }

    @Test
    fun anOlderServerSaysThatItIsTooOld() = runTest {
        open()
        openPage()
        compose.onNodeWithText("Threads done").assertExists()
        compose.onNodeWithText("too old", substring = true).assertExists()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun twoTurnsEndingCloseTogetherRefreshTheReportOnce() = runTest {
        val fake = openWith()
        openPage()
        assertEquals(1, fake.params("missions.usage").size)
        fake.change(member("one", "cart", "idle"))
        settle()
        fake.change(member("two", "pay", "working"))
        settle()
        fake.change(member("two", "pay", "idle"))
        settle()
        assertEquals(1, fake.params("missions.usage").size)
        testScheduler.advanceTimeBy(10_000)
        compose.mainClock.advanceTimeBy(10_000)
        settle()
        assertEquals(2, fake.params("missions.usage").size)
        testScheduler.advanceTimeBy(10_000)
        compose.mainClock.advanceTimeBy(10_000)
        settle()
        assertEquals(2, fake.params("missions.usage").size)
    }

    private fun window(
        percent: Double?,
        scope: String? = null,
        resetsAt: Long? = null,
        length: Long? = 604_800_000,
    ) = LimitWindow("w$percent$scope", "Limit", scope, percent, resetsAt, length)

    private val words = TimeWords(ZoneOffset.UTC, hours24 = true)

    private fun at(text: String) =
        LocalDateTime.parse(text).toInstant(ZoneOffset.UTC).toEpochMilli()

    @Test
    fun theRingIsFilledWithTheTightestLimitElseTheContext() {
        val now = at("2026-12-28T10:00:00")
        val week = window(62.0, resetsAt = at("2026-12-31T09:00:00"))
        val context = SessionContext(80_000, 200_000)
        fun fill(vararg windows: LimitWindow, context: SessionContext? = null) =
            ringFill("codex", "gpt-mini", windows.toList(), context, now, words)
        assertEquals(
            RingFill(0.62f, false, "Weekly: 62% used, resets on Thursday at 09:00"),
            fill(week, window(20.0, length = 18_000_000), context = context),
        )
        assertEquals(0.62f, fill(week, window(99.0, scope = "Big")).share)
        assertEquals(0.99f, fill(week, window(99.0, scope = "Mini")).share)
        assertEquals(0.62f, fill(week, window(99.0, resetsAt = now - 1)).share)
        assertEquals(true, fill(window(85.5)).warns)
        assertEquals(false, fill(window(85.0)).warns)
        assertEquals(RingFill(0.4f, false, "Context: 40% used"), fill(context = context))
        assertEquals(
            "Weekly: 62% used, resets on Thursday at 09:00. Context: 95% used" to true,
            fill(week, context = SessionContext(190_000, 200_000)).let { it.words to it.warns },
        )
        assertEquals(RingFill(0f, false, "Usage"), fill())
    }

    @Test
    fun sharesAndNarrowParts() {
        fun share(part: Long, all: Long) =
            BigInteger.valueOf(part).percentOf(BigInteger.valueOf(all))
        assertNull(share(0, 10))
        assertNull(share(0, 0))
        assertEquals("< 1%", share(4, 1000))
        assertEquals("1%", share(5, 1000))
        assertEquals("100%", share(1000, 1000))
        assertEquals(
            listOf(97f, 2f, 0f, 1f).sum(),
            barParts(listOf(970f, 1f, 0f, 29f), 100f, 2f).sum(),
            0.01f,
        )
        assertEquals(listOf(0f, 2f), barParts(listOf(0f, 1f), 2f, 2f))
        assertEquals(2f, barParts(listOf(1000f, 1f), 100f, 2f)[1])
    }

    @Test
    fun theRingOfTheChatLeadsToAThreadAndToTheUsage() = runTest {
        val fake = openWith()
        openChat()
        loaded("message")
        gone("usage-ring")
        tag("message").performClick()
        settle()
        tag("usage-ring").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        assertEquals(0, fake.params("missions.usage").size)
        go("usage-ring")
        assertEquals(1, fake.params("missions.usage").size)
        compose.onNodeWithText("share of 996K tokens").assertExists()
        gone("ring-this-thread")
        tag("ring-thread-${id("cart")}").assertTextContains("890K · 89%")
        go("see-project-usage")
        gone("ring-sheet")
        tag("project-usage-page").assertExists()
        dismissSheet()
        settle()
        go("usage-ring", "ring-thread-${id("cart")}")
        gone("ring-sheet")
        loaded("message")
        tag("message").performClick()
        settle()
        go("usage-ring")
        compose.onNodeWithText("share of the project").assertExists()
        compose.onNodeWithText("890K · 89%").assertExists()
        assertEquals(
            JsonPrimitive(id("cart")),
            fake.params("missions.usage").last()["thread"],
        )
    }

    @Test
    fun withoutAnythingToSayThereIsNoRing() = runTest {
        open()
        openChat()
        loaded("message")
        tag("message").performClick()
        settle()
        tag("model").assertExists()
        gone("usage-ring")
    }

    @Test
    fun aThreadStillShowsItsContextWithoutProjectUsage() = runTest {
        val fake = open {
            shop()
            agents = catalogue(capable("fake", "contextUsage", "compact"))
            change(
                member("one", "cart").sessionData {
                    putJsonObject("context") {
                        put("used", 80_000)
                        put("limit", 200_000)
                    }
                }
            )
        }
        openChat()
        go("project-overview")
        val thread = "thread-${id("cart")}"
        tag("overview-list").performScrollToNode(hasTestTag(thread))
        go(thread, "message")
        tag("usage-ring").assertContentDescriptionEquals("Context: 40% used")
        go("usage-ring")
        compose.onNodeWithText("40% used").assertExists()
        compose.onNodeWithText("80,000 of 200,000 tokens").assertExists()
        compose.onNodeWithText("compacts the conversation", substring = true).assertExists()
        gone("ring-this-thread")
        gone("see-project-usage")
        assertEquals(0, fake.params("missions.usage").size)
    }

    @Test
    fun aFailedReadingInTheRingLeavesTheLimitsAndCanBeTriedAgain() = runTest {
        val fake = openWith {
            usage.limits = buildJsonObject {
                putJsonArray("agents") {
                    add(
                        usage.agentLimits(
                            "fake",
                            "pro",
                            usage.window("week", "Weekly", 604_800_000, 62.0, null),
                        )
                    )
                }
            }
        }
        fake.failNext("missions.usage", "timed_out", "That took too long.")
        openChat()
        go("message", "usage-ring")
        compose.onNodeWithText("62% used").assertExists()
        compose.onNodeWithText("That took too long.").assertExists()
        tag("see-all-limits").assertExists()
        go("project-usage-retry")
        tag("ring-thread-${id("cart")}").assertExists()
        dismissSheet()
        settle()
        val next = fake.hold("missions.usage")
        go("usage-ring")
        tag("ring-thread-${id("cart")}").assertExists()
        assertEquals(3, fake.params("missions.usage").size)
        next.complete(Unit)
        settle()
    }

    @Test
    fun aPausedProjectHasNoMessageBoxOrRing() = runTest {
        open {
            features += MISSION_USAGE
            missions(
                missions.add("shop", "Shop", session = "chat").sessionData { put("pausedAt", 2) }
            )
        }
        openChat()
        tag("paused-bar").assertExists()
        gone("message")
        gone("usage-ring")
    }
}
