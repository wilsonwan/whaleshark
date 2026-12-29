package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.RESET_ID
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class UsageScreenTest : ShellFixture() {
    @Config(
        qualifiers = "w400dp-h900dp-notnight-mdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    @Test
    fun usageLight() = pictures("light")

    @Config(
        qualifiers = "w400dp-h900dp-night-mdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    @Test
    fun usageDark() = pictures("dark")

    private fun pictures(theme: String) = runTest {
        val fake = usage {
            features = listOf(RESET_ID)
            usage.report = {
                usage.report(
                    usage.figures(input = 21000, cost = 3500000),
                    listOf(
                        "codex" to List(7) { 2000L to 100000L * (it + 1) },
                        "claudecode" to List(7) { 1000L to 100000L },
                    ),
                    emptyList(),
                )
            }
            usage.limits = buildJsonObject {
                putJsonArray("agents") {
                    add(
                        usage
                            .agentLimits(
                                "codex",
                                "pro",
                                usage.window(
                                    "five",
                                    "5h",
                                    18000000,
                                    64.0,
                                    7200000,
                                    System.currentTimeMillis(),
                                ),
                                usage.window(
                                    "week",
                                    "Weekly",
                                    604800000,
                                    92.0,
                                    180000000,
                                    System.currentTimeMillis(),
                                ),
                                banked = 3,
                            )
                            .changed {
                                put("spendReset", true)
                                put("resetId", "r".repeat(32))
                            }
                    )
                }
            }
        }
        fun capture(page: String, node: SemanticsNodeInteraction = compose.onRoot()) {
            val bitmap = node.captureToImage().asAndroidBitmap()
            val out = java.io.File("build/usage").apply { mkdirs() }
            out.resolve("after-$page-$theme.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        awaitTag("usage-total")
        capture("cost")
        fun above(first: String, second: String) {
            fun top(name: String) = compose.onNodeWithText(name).getBoundsInRoot().top
            assertTrue(top(first) < top(second))
        }
        above("Codex", "Claude Code")
        tap("usage-day-0")
        above("Claude Code", "Codex")
        tap("usage-tokens")
        settle()
        above("Codex", "Claude Code")
        tap("usage-limits")
        settle()
        awaitTag("usage-plan-codex")
        tap("usage-plan-codex")
        settle()
        capture("limits", compose.onNode(isDialog()))
        tap("usage-reset-full")
        text("account aaaaaaaaaa (office)").assertExists()
        text("5h and Weekly").assertExists()
        text("2 left after this reset").assertExists()
        capture("confirm", compose.onNode(hasAnyDescendant(hasTestTag("confirm")) and isDialog()))
        tap("confirm")
        settle()
        assertFalse("handle" in fake.params(reset).single())
        tag("usage-reset-full").assertDoesNotExist()
        dismissSheet("Codex limits")
        fake.scoped()
        tap("usage-refresh")
        settle()
        tap("usage-plan-claudecode")
        settle()
        capture("credits", compose.onNode(isDialog()))
    }

    private val reset = "usage.spendReset"

    private fun FakeMachine.scoped(
        id: String = "r".repeat(32),
        enabled: Boolean = true,
        handles: Boolean = true,
    ) {
        features = listOf(RESET_ID)
        val entry =
            usage.agentLimits(
                "claudecode",
                "Ultra",
                usage.window("five", "5h", 18_000_000, 40.0, null),
            )
        val later = System.currentTimeMillis() + 86_400_000
        usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    entry.changed {
                        put("resetId", id)
                        put("spendReset", enabled)
                        put(
                            "limits",
                            entry.getValue("limits").jsonObject.changed {
                                putJsonObject("account") {
                                    put("key", "a".repeat(64))
                                    put("label", "sam@example.test")
                                }
                                putJsonArray("credits") {
                                    fun batch(
                                        kind: String,
                                        count: Long,
                                        expires: Long?,
                                        handle: String,
                                    ) = addJsonObject {
                                        put("kind", kind)
                                        put("count", count)
                                        put("expiresAt", expires)
                                        if (handles) put("handle", handle.repeat(32))
                                    }
                                    batch("weekly", 1, null, "w")
                                    batch("fable", 2, later + 172_800_000, "f")
                                    batch("fable", 1, later, "e")
                                    batch("fable", 1, later, "b")
                                    batch("session", 1, 1, "s")
                                }
                            },
                        )
                    }
                )
            }
        }
    }

    private fun TestScope.openAccount() {
        tap("usage-limits")
        settle()
        tap("usage-plan-claudecode")
        settle()
    }

    @Test
    fun confirmOnceForTheEarliestLiveBatchEvenAcrossRotation() = runTest {
        val fake = usage { scoped() }
        openAccount()
        assertEquals(
            JsonPrimitive(true),
            fake.params("usage.limits").last()["includeScopedCredits"],
        )
        text("Reset time unknown").assertExists()
        text("No expiry reported").assertExists()
        assertEquals(
            2,
            compose
                .onAllNodesWithText("2 × Expires in", substring = true)
                .fetchSemanticsNodes()
                .size,
        )
        tag("usage-reset-session").assertDoesNotExist()
        tap("usage-reset-weekly")
        tap("cancel")
        assertTrue(fake.params(reset).isEmpty())
        tap("usage-reset-fable")
        text("Reset Fable limits for Claude Code on sam@example.test (office)?").assertExists()
        text("3 left after this reset").assertExists()
        val held = fake.hold(reset)
        tap("confirm")
        settle()
        text("Using reset…").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
        compose.activityRule.scenario.recreate()
        settle()
        text("Using reset…").assertExists()
        assertEquals(
            buildJsonObject {
                put("agent", "claudecode")
                put("accountKey", "a".repeat(64))
                put("resetId", "r".repeat(32))
                put("handle", "e".repeat(32))
            },
            fake.params(reset).single(),
        )
        fake.scoped("n".repeat(32))
        held.complete(Unit)
        settle()
        text("Reset used.").assertExists()
        tag("usage-reset-weekly").assertExists()
        assertEquals(1, fake.params(reset).size)
    }

    @Test
    fun lostReplyNeedsANewBalanceAndNeverRepeatsTheSpend() = runTest {
        val fake = usage { scoped() }
        openAccount()
        val held = fake.hold(reset)
        tap("usage-reset-weekly")
        tap("confirm")
        settle()
        fake.drop()
        settle()
        text("Reset answer lost").assertExists()
        text("Not connected").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
        held.complete(Unit)
        val refresh = fake.hold("usage.limits")
        fake.scoped("n".repeat(32))
        fake.connect()
        settle()
        tag("usage-reset-weekly").assertDoesNotExist()
        assertEquals(JsonPrimitive(true), fake.params("usage.limits").last()["refresh"])
        refresh.complete(Unit)
        settle()
        tag("usage-reset-weekly").assertExists()
        assertEquals(1, fake.params(reset).size)
    }

    @Test
    fun aSilentConnectionTimesOutAndWaitsForTheFinishedBalance() = runTest {
        val fake = usage { scoped() }
        openAccount()
        val held = fake.hold(reset)
        tap("usage-reset-weekly")
        tap("confirm")
        settle()
        val entry = fake.usage.limits.getValue("agents").jsonArray.first().jsonObject
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    entry.changed {
                        put("state", "waiting")
                        put("spendReset", false)
                    }
                )
            }
        }
        kotlinx.coroutines.delay(120_001)
        settle()
        text("Reset answer lost").assertExists()
        text("Updating limits").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
        fake.scoped("n".repeat(32))
        kotlinx.coroutines.delay(2000)
        settle()
        tag("usage-reset-weekly").assertExists()
        held.complete(Unit)
        settle()
        assertEquals(1, fake.params(reset).size)
    }

    @Test
    fun aFailedBalanceCheckDoesNotUnlockAnotherReset() = runTest {
        val fake = usage { scoped() }
        openAccount()
        fake.failNext(reset, "timed_out", "Timed out")
        fake.failNext("usage.limits", "failed", "Try later")
        tap("usage-reset-weekly")
        tap("confirm")
        settle()
        text("Reset answer lost").assertExists()
        text("Refresh limits to use a reset").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
        assertEquals(1, fake.params(reset).size)
    }

    @Test
    fun anOfflineAccountStillOpensAndCannotSpend() = runTest {
        val fake = usage { scoped() }
        tap("usage-limits")
        settle()
        fake.drop()
        settle()
        tap("usage-plan-claudecode")
        text("Not connected").assertExists()
        text("No expiry reported").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
        assertTrue(fake.params(reset).isEmpty())
    }

    @Test
    fun olderServersKeepCreditsReadableWithoutResetActions() = runTest {
        usage {
            scoped()
            features = emptyList()
        }
        openAccount()
        text("Update the server").assertExists()
        text("No expiry reported").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
    }

    @Test
    fun scopedCreditsWithoutHandlesAreReadOnly() = runTest {
        usage { scoped(handles = false) }
        openAccount()
        text("No usable reset reported").assertExists()
        tag("usage-reset-weekly").assertDoesNotExist()
        tag("usage-reset-full").assertDoesNotExist()
    }

    @Test
    fun unsupportedAgentsShowWhyResetIsUnavailable() = runTest {
        usage { scoped(enabled = false) }
        openAccount()
        text("Resets unavailable for this agent").assertExists()
        tag("usage-reset-fable").assertDoesNotExist()
    }

    private suspend fun TestScope.usage(prepare: suspend FakeMachine.() -> Unit = {}): FakeMachine {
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
    fun anOwnNameStandsInTheRowsTheChartTheFilterAndTheLimits() = runTest {
        val fake = usage {
            change(
                FakeMachine.settings(
                    "agentPreferences" to buildJsonObject {},
                    "agentDetails" to
                        Json.parseToJsonElement("""{"codex":{"name":"Lamp","colour":"#2e9457"}}"""),
                )
            )
            usage.report = {
                usage.report(
                    usage.figures(input = 21000, cost = 3500000),
                    listOf("codex" to List(7) { 2000L to 100000L }),
                    emptyList(),
                )
            }
            usage.limits = buildJsonObject {
                putJsonArray("agents") {
                    add(
                        usage.agentLimits(
                            "codex",
                            "pro",
                            usage.window(
                                "five",
                                "5h",
                                18000000,
                                64.0,
                                7200000,
                                System.currentTimeMillis(),
                            ),
                        )
                    )
                }
            }
        }
        awaitTag("usage-total")
        text("Lamp").assertExists()
        text("Codex").assertDoesNotExist()
        tag("usage-day-0").assert(hasContentDescription("Lamp", substring = true))
        tap("usage-filter")
        holds("usage-agent-codex", "Lamp")
        dismissSheet("Show usage for")
        tap("usage-limits")
        settle()
        holds("usage-plan-codex", "Lamp")
        holds("usage-plan-codex", "Pro 200")
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun limitsRefreshAtReset() = runTest {
        val fake = usage()
        val now = System.currentTimeMillis()
        fun reading(used: Double, reset: Long) = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits(
                        "claudecode",
                        "max",
                        fake.usage.window("week", "Weekly", 604_800_000, 40.0, 86_400_000, now),
                        fake.usage.window("five", "5h", 18_000_000, used, reset, now),
                    )
                )
            }
        }
        fake.usage.limits = reading(100.0, 10_000)
        tap("usage-limits")
        settle()
        compose.onNodeWithText("0% left").assertExists()
        val held = fake.hold("usage.limits")
        fake.usage.limits = reading(0.0, 18_010_000)
        compose.mainClock.advanceTimeBy(12_000)
        settle()
        assertEquals(2, fake.params("usage.limits").size)
        compose.onNodeWithText("0% left").assertDoesNotExist()
        text("60% left").assertExists()
        held.complete(Unit)
        settle()
        text("100% left").assertExists()
    }

    @Test
    fun aRefreshAcrossResetRetriesTheOldReadingOnce() = runTest {
        val fake = usage()
        val now = System.currentTimeMillis()
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits(
                        "claudecode",
                        "max",
                        fake.usage.window("five", "5h", 18_000_000, 100.0, 10_000, now),
                    )
                )
            }
        }
        tap("usage-limits")
        settle()
        val held = fake.hold("usage.limits")
        tap("usage-refresh")
        settle()
        compose.mainClock.advanceTimeBy(12_000)
        settle()
        assertEquals(2, fake.params("usage.limits").size)
        held.complete(Unit)
        settle()
        kotlinx.coroutines.delay(10_000)
        settle()
        assertEquals(3, fake.params("usage.limits").size)
        text("0% left").assertDoesNotExist()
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
    fun failedLimitsShowTheReasonInsteadOfAnEmptyPlanList() = runTest {
        usage {
            usage.limits = buildJsonObject {
                putJsonArray("agents") {
                    addJsonObject {
                        put("agent", "codex")
                        put("state", "failed")
                        put("message", "Sign in to read plan limits.")
                        put("limits", JsonNull)
                        put("readAt", JsonNull)
                        put("spendReset", false)
                    }
                }
            }
        }
        tap("usage-limits")
        settle()
        text("office · Codex · Sign in to read plan limits.").assertExists()
        text("No plan limits reported").assertDoesNotExist()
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

    private suspend fun TestScope.openBoth(machines: Map<String, FakeMachine>): List<MachineEntry> {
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
        awaitTag("search")
        tap("place-USAGE")
        settle()
        return entries
    }

    @Test
    fun breakdownCombinesModelsAndRanksSessionsBeforeTheLimit() = runTest {
        suspend fun computer(name: String, count: Int, tokens: Long, cost: Long) =
            FakeMachine(backgroundScope).apply {
                usage.report = { params ->
                    val total = usage.figures(input = tokens * count, cost = cost * count)
                    val rows =
                        if (params["by"]?.jsonPrimitive?.content == "session")
                            List(count) { index ->
                                usage.figures(input = tokens, cost = cost).changed {
                                    put("agent", "codex")
                                    put("session", "$name-$index")
                                    put("title", "$name task $index")
                                }
                            }
                        else
                            listOf(
                                total.changed {
                                    put("agent", "codex")
                                    put("model", "shared")
                                }
                            )
                    usage.report(total, null, rows).changed { put("sessions", count) }
                }
                connect()
            }
        openBoth(
            mapOf(
                "m" to computer("Office", 1, 200, 7_000_000),
                "n" to computer("Laptop", 100, 500, 30_000),
            )
        )
        val main = tag("usage-main")
        main.performScrollToNode(hasTestTag("usage-breakdown"))
        main.performScrollToNode(hasTestTag("usage-row-0"))
        holds("usage-row-0", "shared")
        holds("usage-row-0", "$10.00")
        tag("usage-row-1").assertDoesNotExist()
        main.performScrollToNode(hasTestTag("usage-by"))
        tap("usage-by")
        tap("usage-by-session")
        settle()
        main.performScrollToNode(hasTestTag("usage-row-0"))
        holds("usage-row-0", "Office task 0")
        text("Showing the first 100 of 101").assertExists()
        tap("usage-tokens")
        settle()
        main.performScrollToNode(hasTestTag("usage-row-0"))
        holds("usage-row-0", "Laptop task 0")
    }

    @Test
    fun theTotalSaysWhichConnectionItLeavesOut() = runTest {
        val machines =
            listOf("m", "n").associateWith {
                FakeMachine(backgroundScope).apply { connect() }
            }
        val entries = openBoth(machines)
        val current = shell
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
