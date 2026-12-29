package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.USAGE_CHOICE
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class UsageChoiceTest : ShellFixture() {
    private fun answers(vararg answers: Pair<String, Boolean>) =
        FakeMachine.settings(
            "usageSources" to JsonObject(answers.associate { it.first to JsonPrimitive(it.second) })
        )

    private fun TestScope.computer(
        settings: JsonObject = answers(),
        asks: Boolean = true,
    ) =
        FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), settings),
            )
            .apply {
                if (asks) features += USAGE_CHOICE
                usage.outside =
                    listOf(
                        usage.outside("claudecode", "Claude Code"),
                        usage.outside("codex", "Codex", history = false),
                        usage.outside("pi", "Pi", limits = false),
                    )
            }

    private fun FakeMachine.unused() = apply {
        usage.report = {
            usage.report(usage.figures().changed { put("turns", 0) }, emptyList(), emptyList())
        }
        usage.limits = buildJsonObject {
            putJsonArray("agents") {
                addJsonObject {
                    put("agent", "codex")
                    put("state", "missing")
                    put("limits", JsonNull)
                    put("readAt", JsonNull)
                    put("message", JsonNull)
                    put("spendReset", false)
                    put("choice", "open")
                }
            }
        }
    }

    private suspend fun TestScope.show(vararg machines: Pair<String, FakeMachine>) {
        for ((_, fake) in machines) fake.connect()
        val byId = machines.toMap()
        app.sessions = { connection, project ->
            MachineSessions(
                byId.getValue(connection.entry.name),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                machineId = connection.entry.id,
                clock = testScheduler.timeSource,
            )
        }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                machines.map { (name, _) ->
                    MachineEntry(name, name, "sam", listOf(Address("$name.example", 22)))
                }
            )
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
        tap("place-USAGE")
        settle()
    }

    private fun TestScope.settle() {
        repeat(4) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun FakeMachine.saved() = params("settings.update").map { it.toString() }

    private fun reach(tag: String) =
        tag("usage-main").performScrollToNode(hasTestTag(tag)).let { tag(tag) }

    @Test
    fun theCardStandsAboveTheNumbersAndAllowsOnlyWhatIsOn() = runTest {
        val fake = computer(answers("grok" to true))
        show("office" to fake)
        tag("usage-question").assertExists()
        text("Which agents may Usage read?").assertExists()
        tag("usage-ask-claudecode")
            .assertIsOn()
            .assertTextContains("Saved conversations and plan limits")
        tag("usage-ask-codex").assertTextContains("Plan limits")
        tag("usage-ask-pi").assertTextContains("Saved conversations")
        reach("usage-total").assertTextEquals("$2.50")
        tag("usage-outside").assertDoesNotExist()

        reach("usage-question")
        tap("usage-ask-codex")
        settle()
        tag("usage-ask-codex").assertIsOff()
        assertEquals(emptyList<String>(), fake.saved())
        val reports = fake.params("usage.report").size

        tap("usage-allow")
        settle()
        assertEquals(
            listOf(
                """{"usageSources":{"grok":true,"claudecode":true,"codex":false,"pi":true},""" +
                    """"changed":{"usageSources":["claudecode","codex","pi"]}}"""
            ),
            fake.saved(),
        )
        tag("usage-question").assertDoesNotExist()
        assertEquals(reports + 1, fake.params("usage.report").size)
        compose.onNodeWithContentDescription("Your choice was saved.").assertExists()
        reach("usage-outside")
            .assertTextEquals("Also read outside Whaleshark: Claude Code and Pi. Not read: Codex.")
    }

    @Test
    fun withoutNumbersOnlyTheCardSpeaks() = runTest {
        val fake = computer().unused()
        show("office" to fake)
        tag("usage-question").assertExists()
        text("No usage in this period").assertDoesNotExist()
        tap("usage-tokens")
        settle()
        tag("usage-question").assertExists()
        tap("usage-limits")
        settle()
        tag("usage-question").assertExists()
        text("No plan limits reported").assertDoesNotExist()
        tag("usage-plans").performScrollToNode(hasTestTag("usage-refuse"))
        tap("usage-refuse")
        settle()
        assertEquals(
            """{"claudecode":false,"codex":false,"pi":false}""",
            fake.params("settings.update").single()["usageSources"].toString(),
        )
        text("No plan limits reported").assertExists()
        tag("usage-outside").assertTextContains("Only sessions in Whaleshark count.", true)
        tap("usage-cost")
        settle()
        text("No usage in this period").assertExists()
        tag("usage-outside").assertExists()
    }

    @Test
    fun theSwitchesLiveThroughARotation() = runTest {
        val fake = computer()
        show("office" to fake)
        tap("usage-ask-pi")
        compose.activityRule.scenario.recreate()
        settle()
        tag("usage-ask-pi").assertIsOff()
        tag("usage-ask-codex").assertIsOn()
        assertTrue(fake.saved().isEmpty())
    }

    @Test
    fun anAnswerFromElsewhereTakesOnlyItsRowAway() = runTest {
        val fake = computer()
        show("office" to fake)
        tap("usage-ask-pi")
        launch { fake.change(answers("claudecode" to true)) }
        settle()
        tag("usage-ask-claudecode").assertDoesNotExist()
        tag("usage-ask-codex").assertIsOn()
        tag("usage-ask-pi").assertIsOff()
        launch { fake.change(answers("claudecode" to true, "codex" to true, "pi" to false)) }
        settle()
        tag("usage-question").assertDoesNotExist()

        fake.usage.outside += fake.usage.outside("grok", "Grok Build")
        fake.agents = catalogue(capable("grok"))
        launch { fake.modelsChange("grok") }
        settle()
        tag("usage-ask-grok").assertIsOn()
        tag("usage-ask-pi").assertDoesNotExist()
        reach("usage-total").assertTextEquals("$2.50")
    }

    @Test
    fun eachComputerGetsTheAnswerForTheAgentsThatWaitThere() = runTest {
        val office = computer()
        val laptop = computer(answers("claudecode" to true, "codex" to true))
        val older = computer(FakeMachine.settings(), asks = false)
        show("office" to office, "laptop" to laptop, "attic" to older)
        tag("usage-ask-claudecode")
            .assertTextContains("Saved conversations and plan limits · office")
        tag("usage-ask-pi").assertTextContains("Saved conversations · laptop and office")
        assertTrue(older.params("usage.sources").isEmpty())

        laptop.failNext("settings.update", "internal", "The disk is full")
        tap("usage-ask-pi")
        tag("usage-main").performScrollToNode(hasTestTag("usage-allow"))
        tap("usage-allow")
        settle()
        assertEquals(1, office.saved().size)
        assertEquals(
            """{"pi":false}""",
            laptop
                .params("settings.update")
                .single()
                .getValue("usageSources")
                .jsonObject
                .filterKeys { it == "pi" }
                .let(::JsonObject)
                .toString(),
        )
        text("laptop · The disk is full").assertExists()
        tag("usage-ask-claudecode").assertDoesNotExist()
        tag("usage-ask-pi").assertIsOff().assertTextContains("Saved conversations · laptop")

        tag("usage-main").performScrollToNode(hasTestTag("usage-allow"))
        tap("usage-allow")
        settle()
        tag("usage-question").assertDoesNotExist()
        assertEquals(1, office.saved().size)
        assertTrue(older.saved().isEmpty())
        reach("usage-outside")
            .assertTextEquals("Also read outside Whaleshark: Claude Code and Codex. Not read: Pi.")
    }

    @Test
    fun aComputerThatIsLostWhileItSavesStaysInTheCard() = runTest {
        val fake = computer()
        show("office" to fake)
        fake.stall("settings.update")
        reach("usage-refuse")
        tap("usage-refuse")
        settle()
        tag("usage-refuse").assertIsNotEnabled()
        tag("usage-allow").assertIsNotEnabled()
        fake.drop()
        settle()
        tag("usage-ask-pi").assertExists()
        tag("usage-allow").assertIsEnabled()
        text("office · The connection was lost").assertExists()
        fake.connect()
        settle()
        tag("usage-main").performScrollToNode(hasTestTag("usage-refuse"))
        tap("usage-refuse")
        settle()
        tag("usage-question").assertDoesNotExist()
    }

    @Test
    fun theLineLeadsToASwitchForEachAgent() = runTest {
        val fake = computer(answers("claudecode" to true, "codex" to true, "pi" to false))
        show("office" to fake)
        reach("usage-outside-change").performClick()
        settle()
        tag("usage-outside-office-pi").assertIsOff().performClick()
        settle()
        tag("usage-outside-office-pi").assertIsOn()
        assertEquals(
            """{"usageSources":["pi"]}""",
            fake.params("settings.update").single()["changed"].toString(),
        )
        fake.failNext("settings.update", "internal", "The disk is full")
        tap("usage-outside-office-codex")
        settle()
        tag("usage-outside-office-codex").assertIsOn()
        text("The disk is full").assertExists()
        tap("usage-outside-office-codex")
        settle()
        dismissSheet("Usage outside Whaleshark")
        reach("usage-outside")
            .assertTextEquals("Also read outside Whaleshark: Claude Code and Pi. Not read: Codex.")
        tap("usage-filter")
        tap("usage-agent-codex")
        settle()
        dismissSheet("Show usage for")
        reach("usage-outside")
            .assertTextEquals(
                "Codex is not read outside Whaleshark. Its sessions in Whaleshark count."
            )
    }

    @Test
    fun aSavedNoTakesTheVisibleAmountAwayBeforeAnyNewAnswer() = runTest {
        val fake = computer(answers("claudecode" to true, "codex" to true, "pi" to true))
        show("office" to fake)
        tag("usage-total").assertTextEquals("$2.50")
        val old = fake.hold("usage.report")
        tap("usage-refresh")
        settle()
        tag("usage-total").assertTextEquals("$2.50")
        val reduced = fake.hold("usage.report")
        val report = fake.usage.report
        fake.usage.report = { params ->
            report(params).changed { put("totals", fake.usage.figures(cost = 1_000_000)) }
        }
        launch { fake.change(answers("claudecode" to false, "codex" to true, "pi" to true)) }
        settle()
        tag("usage-total").assertDoesNotExist()
        tag("usage-status").assertTextEquals("Reading usage…")
        old.complete(Unit)
        settle()
        tag("usage-total").assertDoesNotExist()
        reduced.complete(Unit)
        settle()
        tag("usage-total").assertTextEquals("$1.00")
        reach("usage-outside").assertTextContains("Not read: Claude Code.", true)
        assertTrue(fake.saved().isEmpty())
    }

    @Test
    fun anOlderServerIsAskedNothing() = runTest {
        val fake = computer(FakeMachine.settings(), asks = false).unused()
        show("office" to fake)
        text("No usage in this period").assertExists()
        tag("usage-question").assertDoesNotExist()
        tag("usage-outside").assertDoesNotExist()
        assertTrue(fake.params("usage.sources").isEmpty())
    }

    @Test
    fun theFirstNumbersWaitAMomentForTheCard() = runTest {
        val fake = computer()
        val sources = fake.hold("usage.sources")
        show("office" to fake)
        assertEquals(1, fake.params("usage.report").size)
        tag("usage-total").assertDoesNotExist()
        delay(501)
        settle()
        tag("usage-total").assertExists()
        tag("usage-question").assertDoesNotExist()
        sources.complete(Unit)
        settle()
        text("Which agents may Usage read?").assertIsDisplayed()
        tag("usage-ask-pi").assertIsDisplayed()
        tap("usage-ask-pi")
        settle()
        tag("usage-ask-pi").assertIsOff()
        assertTrue(fake.saved().isEmpty())
    }

    @Config(qualifiers = "w320dp-h640dp-mdpi", fontScale = 2f)
    @Test
    fun theLargestTextFitsASmallPhone() = runTest {
        val fake = computer()
        show("office" to fake)
        tag("usage-main").performScrollToNode(hasTestTag("usage-allow"))
        val card = tag("usage-question").getBoundsInRoot()
        val refuse = tag("usage-refuse").getBoundsInRoot()
        val allow = tag("usage-allow").getBoundsInRoot()
        assertTrue(card.left >= 0.dp && card.right <= 320.dp)
        assertTrue(refuse.bottom <= allow.top)
        assertTrue(allow.left >= card.left && allow.right <= card.right)
        assertTrue(allow.bottom - allow.top >= 48.dp)
        tap("usage-allow")
        settle()
        tag("usage-question").assertDoesNotExist()
    }

    @Config(qualifiers = "w900dp-h700dp-mdpi")
    @Test
    fun aWideWindowAsksAtTheTopOfTheFirstColumn() = runTest {
        show("office" to computer())
        val card = tag("usage-question").getBoundsInRoot()
        val totals = tag("usage-totals").getBoundsInRoot()
        assertTrue(card.right <= totals.left)
        val row = tag("usage-ask-pi").getBoundsInRoot()
        assertTrue(row.bottom - row.top >= 56.dp)
        val refuse = tag("usage-refuse").getBoundsInRoot()
        val allow = tag("usage-allow").getBoundsInRoot()
        assertEquals(refuse.top, allow.top)
        val refuseWidth = refuse.right - refuse.left
        assertEquals(refuseWidth.value, (allow.right - allow.left).value, 1f)
        assertTrue(allow.bottom - allow.top >= 48.dp)
        tap("usage-limits")
        settle()
        val wide = tag("usage-question").getBoundsInRoot()
        assertTrue(wide.right - wide.left <= 512.dp)
    }

    @Test
    fun theCardIsReadInOrderAndNamesItsParts() = runTest {
        show("office" to computer())
        val card = tag("usage-question").fetchSemanticsNode()
        assertTrue(card.config[SemanticsProperties.IsTraversalGroup])
        compose
            .onNodeWithText("Which agents may Usage read?")
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        for (agent in listOf("claudecode", "codex", "pi")) tag("usage-ask-$agent")
            .assertIsToggleable()
    }

    @Config(
        qualifiers = "w400dp-h900dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    @Test
    fun picturesLight() = pictures("light")

    @Config(
        qualifiers = "w400dp-h900dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    @Test
    fun picturesDark() = pictures("dark")

    @Config(
        qualifiers = "w320dp-h900dp-notnight-xhdpi",
        fontScale = 2f,
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    @Test
    fun picturesLargest() = pictures("largest")

    private fun capture(name: String, node: SemanticsNodeInteraction = compose.onRoot()) {
        val bitmap = node.captureToImage().asAndroidBitmap()
        val out = java.io.File("build/usage").apply { mkdirs() }
        out.resolve("$name.png").outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun pictures(theme: String) = runTest {
        val fake = computer()
        val report = fake.usage.report
        fake.unused()
        show("office" to fake)
        capture("choice-empty-$theme")
        fake.usage.report = report
        tap("usage-refresh")
        settle()
        capture("choice-card-$theme")
        launch { fake.change(answers("claudecode" to true, "codex" to true)) }
        settle()
        capture("choice-one-$theme")
        launch { fake.change(answers("claudecode" to true, "codex" to true, "pi" to false)) }
        settle()
        reach("usage-outside-change")
        capture("choice-line-$theme")
        tap("usage-outside-change")
        settle()
        capture("choice-sheet-$theme", compose.onNode(isDialog()))
        dismissSheet("Usage outside Whaleshark")
        fake.agents = catalogue(capable("codex"))
        launch { fake.modelsChange("codex") }
        settle()
        openSettings("agents")
        settle()
        tap("agent-codex")
        settle()
        tag("agent-page-list").performScrollToNode(hasTestTag("usage-sources"))
        capture("choice-agent-$theme")
    }
}
