package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.WhalesharkColors
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AgentPickerTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun tap(value: String) = tag(value).performClick()

    private fun state(value: String) =
        SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, value)

    private val polite =
        SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)

    private fun menu() = compose.onNodeWithContentDescription("Menu").performClick()

    private val context
        get() = compose.onNodeWithTag("context", useUnmergedTree = true)

    private fun entry(label: String) {
        menu()
        context.assertTextEquals(label)
        tap("menu-Details")
    }

    private fun noEntry() {
        menu()
        tag("menu-Details").assertExists()
        context.assertDoesNotExist()
        tap("menu-Details")
        dismiss("Details")
    }

    private fun level(index: Int) =
        tag("thinking").performSemanticsAction(SemanticsActions.SetProgress) {
            check(it(index.toFloat()))
        }

    private fun pick(id: String) {
        tap("all-models")
        tap("model-id-$id")
    }

    private fun dismiss(title: String = "Model") {
        compose.dismissSheet(title)
        compose.waitForIdle()
    }

    @Test
    fun loadingRetryHiddenTextDefaultsAndUnlistedChoices() = runTest {
        lateinit var held: kotlinx.coroutines.CompletableDeferred<Unit>
        val fake =
            open(0) {
                agents = catalogue(capable("fake", "models"))
                models["fake"] =
                    listing(
                        model("b", "low").changed {
                            put("name", "B\u202e")
                            put("description", "hello\u200b")
                        }
                    )
                change(conversation())
                failNext("agents.models", "unsupported", "ignored")
                held = hold("agents.models")
            }
        tap("message")
        tag("model")
            .assertContentDescriptionEquals("Agent and model")
            .assert(state("Agent fake, a, high"))
            .performClick()
        text("Loading models…").assertExists()
        tag("thinking").assertDoesNotExist()
        dismiss()
        noEntry()
        held.complete(Unit)
        settle()
        text("The agent does not offer this.").assert(polite)
        val count = fake.params("agents.list").size
        tap("retry-models")
        settle()
        assertEquals(count, fake.params("agents.list").size)
        tag("model").assert(state("Agent fake, a, high")).performClick()
        tag("short-fake-a")
            .assertTextEquals("a", NO_LONGER_OFFERED)
            .assertIsSelected()
            .assertIsNotEnabled()
        tap("all-models")
        tag("model-id-a").assertDoesNotExist()
        tag("model-gone").assertTextEquals("a").assertIsSelected().assertIsNotEnabled()
        tag("model-default").assertTextEquals("Agent's default").assertIsNotSelected()
        tag("model-id-b")
            .assertTextContains("Bhidden character U+202E")
            .assertTextContains("hellohidden character U+200B")
            .performClick()
        settle()
        assertEquals(setModel("s", "b", null).params, fake.params("sessions.setModel").single())
        tap("model")
        tag("thinking-only").assertDoesNotExist()
        fake.change(conversation().sessionData { put("model", "b") })
        settle()
        tag("thinking").assertDoesNotExist()
        tag("thinking-gone").assertTextEquals("Thinking", "high")
        tap("thinking-only")
        settle()
        assertEquals(setModel("s", "b", "low").params, fake.params("sessions.setModel").last())
        fake.models["fake"] = listing()
        fake.drop()
        settle()
        tag("model").assertIsNotEnabled()
        tag("all-models").assertDoesNotExist()
        fake.connect()
        settle()
        tap("model")
        tap("all-models")
        text("No models").assertDoesNotExist()
        tap("model-default")
        settle()
        assertEquals(setModel("s", null, null).params, fake.params("sessions.setModel").last())
    }

    @Test
    fun aRefusedThinkingChangePutsTheSliderBack() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("fake", "models"))
                models["fake"] = fullList
                change(conversation())
            }
        tap("message")
        tap("model")
        tag("thinking").assert(state("Think high"))
        fake.failNext("sessions.setModel", "model_unavailable", "no")
        level(0)
        settle()
        assertEquals(1, fake.params("sessions.setModel").size)
        tag("thinking").assert(state("Think high"))
    }

    @Test
    fun aModelChangeKeepsOnlyAnOfferedLevelAndBothWaitForTheReply() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("fake", "models"))
                models["fake"] = fullList
                change(conversation(state = "working"))
            }
        tap("message")
        tag("model").assert(state("Agent fake, Name a, Think high")).performClick()
        tap("all-models")
        tag("model-default").assertDoesNotExist()
        tag("agent-fake").assertIsSelected()
        tag("model-id-a").assertTextEquals("Name a", "Default").assertIsSelected()
        tag("model-id-b").assertTextEquals("Name b").assertIsNotSelected()
        val held = fake.hold("sessions.setModel")
        tap("model-id-b")
        settle()
        tag("model").assert(state("Agent fake, Name b, Think high, busy"))
        tap("model")
        tap("short-fake-c")
        tag("stop").assertIsEnabled()
        held.complete(Unit)
        settle()
        assertEquals(setModel("s", "b", "high").params, fake.params("sessions.setModel").single())
        fake.failNext("sessions.setModel", "model_unavailable", "not\tavailable")
        tap("short-fake-a")
        settle()
        compose.onAllNodesWithText("not?available").onFirst().assert(polite)
        tap("model")
        tag("short-fake-b").assertIsSelected()
        tap("short-fake-c")
        settle()
        tap("model")
        tag("thinking").assertDoesNotExist()
        assertEquals(setModel("s", "c", null).params, fake.params("sessions.setModel").last())
    }

    @Test
    fun contextAndCompactAreOfferedIndependentlyAndTrackTheDirectory() = runTest {
        val fake =
            open(0) {
                agents =
                    catalogue(
                        agentEntry("fake"),
                        capable("meter", "contextUsage"),
                        capable("only", "compact"),
                        capable("both", "compact", "contextUsage"),
                    )
            }
        tap("message")
        tag("model").assert(state("Agent fake")).assertIsNotEnabled()
        noEntry()
        fake.change(conversation("meter"))
        settle()
        noEntry()
        menu()
        tap("menu-Details")
        tag("compact").assertDoesNotExist()
        fun usage(used: Long, limit: Long) =
            conversation("meter").sessionData {
                putJsonObject("context") {
                    put("used", used)
                    put("limit", limit)
                }
            }
        fake.change(usage(84000, 200000))
        settle()
        text("42% used").assertExists()
        text("84,000 of 200,000 tokens").assertExists()
        dismiss("Details")
        entry("Context 42%")
        fake.change(usage(207, 200))
        settle()
        text("104% used").assertExists()
        tap("menu-back")
        context.assertTextEquals("Context 104%")
        fake.change(usage(MAX_SAFE_INTEGER, 1))
        settle()
        context.assertTextEquals("Context 900719925474099100%")
        tap("menu-Details")
        text("9,007,199,254,740,991 of 1 tokens").assertExists()
        dismiss("Details")
        fake.change(conversation("only"))
        settle()
        menu()
        context.assertDoesNotExist()
        tap("menu-Details")
        tag("compact").assertIsEnabled()
        dismiss("Details")
        fake.change(conversation("both", "idle"))
        settle()
        menu()
        tap("menu-Details")
        text("Compacting summarises the conversation to free context.").assertExists()
        tag("compact").assertIsNotEnabled()
        for (status in listOf("working", "needs-you")) {
            fake.change(conversation("both", status))
            settle()
            tag("compact").assertIsNotEnabled()
        }
        fake.change(
            conversation("both", "working").sessionData {
                putJsonObject("hold") {
                    put("reason", "wait")
                    put("until", 1234)
                }
            }
        )
        settle()
        tag("compact").assertIsNotEnabled()
        fake.change(conversation("both"))
        settle()
        fake.failNext("sessions.compact", "session_busy", "still busy")
        tap("compact")
        settle()
        text("still busy").assert(polite)
        val held = fake.hold("sessions.compact")
        tap("compact")
        settle()
        tag("compact").assertIsNotEnabled()
        held.complete(Unit)
        settle()
        tag("compact").assertDoesNotExist()
        tag("stop").assertIsEnabled()
        assertEquals(
            listOf(compactSession("s").params, compactSession("s").params),
            fake.params("sessions.compact"),
        )
        assertTrue(sessions.timeline.value!!.snapshot.value.items.isEmpty())
    }

    @Test
    fun theContextWarnsInAmberWhenNearlyFull() = runTest {
        val fake = open(0) { agents = catalogue(capable("meter", "contextUsage")) }
        fun colour(): Color {
            val results = mutableListOf<TextLayoutResult>()
            compose
                .onNode(hasText("Context", substring = true), useUnmergedTree = true)
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { check(it(results)) }
            return results.single().layoutInput.style.color
        }
        suspend fun use(percent: Long) {
            fake.change(
                conversation("meter").sessionData {
                    putJsonObject("context") {
                        put("used", percent)
                        put("limit", 100)
                    }
                }
            )
            settle()
        }
        use(89)
        menu()
        val amber = WhalesharkColors(false)[ColorTokens.statusApprBadgeFg]
        assertNotEquals(amber, colour())
        use(90)
        assertEquals(amber, colour())
    }

    @Test
    fun theDetailsFollowTheAgentAndTheConnection() = runTest {
        val fake =
            open(0) {
                agents =
                    catalogue(
                        capable("both", "compact", "contextUsage"),
                        capable("next", "compact"),
                    )
                change(conversation("both"))
            }
        menu()
        tap("menu-Details")
        tag("compact").assertExists()
        fake.change(conversation("next"))
        settle()
        tag("compact").assertIsEnabled()
        fake.drop()
        settle()
        tag("compact").assertDoesNotExist()
        tag("details").assertExists()
        dismiss("Details")
        noEntry()
    }

    @Test
    fun compactionRevisionsReplaceHistoryWithoutAnnouncements() = runTest {
        val fake = open(1, { example(63) })
        val running = "Compacting the conversation"
        await(hasContentDescription(running))
        val before = compose.onNodeWithContentDescription(running)
        before.assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
        var rev = 64
        suspend fun revise(seq: Int, trigger: String, spoken: String) {
            fake.publish(
                "s",
                example(seq).changed {
                    put("id", "item-63")
                    put("seq", 63)
                    put("rev", ++rev)
                    put("trigger", trigger)
                },
            )
            settle()
            await(hasContentDescription(spoken))
            compose
                .onNodeWithContentDescription(spoken)
                .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
            assertEquals(1, sessions.timeline.value!!.snapshot.value.items.size)
        }
        for (trigger in listOf("auto", "manual")) {
            val suffix = if (trigger == "auto") " automatically" else ""
            revise(65, trigger, "Compacted the conversation$suffix, 152,300 → 18,400 tokens")
            before.assertDoesNotExist()
            revise(67, trigger, "Compacted the conversation$suffix")
            revise(69, trigger, "Compaction failed$suffix")
            val error = "The agent could not summarise the conversation"
            text(error).assertDoesNotExist()
            tap("disclosure")
            text(error).assertExists()
            revise(71, trigger, "Compaction cancelled$suffix")
            text(error).assertDoesNotExist()
            revise(63, trigger, running + suffix)
        }
    }

    private suspend fun TestScope.openNewSession(
        agents: JsonObject = catalogue(capable("fake", "models", "compact"), agentEntry("none")),
        setup: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val app = compose.activity.application as ScriptedApp
        val fake = FakeMachine(backgroundScope, agents = agents)
        fake.models["fake"] = fullList
        fake.setup()
        fake.connect()
        val scope = backgroundScope
        val dispatcher = StandardTestDispatcher(testScheduler)
        app.sessions = { _, project -> MachineSessions(fake, "office", scope, project, dispatcher) }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("search"))
        await(hasTestTag("new-session"))
        tap("new-session")
        settle()
        await(hasTestTag("model"))
        return fake
    }

    @Test
    fun restoringTheNewSessionRouteWithFreshMachineStateLoadsModels() = runTest {
        val fake = openNewSession()
        val app = compose.activity.application as ScriptedApp
        val machine = app.shell.machines.value!!.single()
        assertEquals(1, fake.params("agents.models").size)
        val original = checkNotNull(machine.sessions)
        assertEquals(1, original.newSession.visit)
        original.cancel()
        val fresh =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                machine.project,
                StandardTestDispatcher(testScheduler),
            )
        fake.models["fake"] = listing(model("restored", default = true))
        app.shell.machines.value = listOf(machine.copy(sessions = fresh))
        compose.activityRule.scenario.recreate()
        await(hasTestTag("start-composer"))
        settle()
        assertEquals(2, fake.params("agents.models").size)
        tag("model").assertIsEnabled().assert(state("Agent fake, Name restored"))
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun theModelKeepsItsNameWhileOfflineAndUntilTheListIsReadAgain() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("fake", "models"))
                models["fake"] = listing(model("a", "high", default = true))
                change(conversation())
            }
        tap("message")
        settle()
        val named = state("Agent fake, Name a, Think high")
        tag("model").assert(named)
        fake.drop()
        settle()
        tag("model").assert(named).assertIsNotEnabled()
        val held = fake.hold("agents.models")
        fake.connect()
        settle()
        tag("model").assert(named)
        held.complete(Unit)
        settle()
        tag("model").assert(named).assertIsEnabled()
    }

    @Test
    fun newChoicesResetAndRotationNeverRepeatsAWrite() = runTest {
        val fake = openNewSession()
        tag("model").assert(state("Agent fake, Name a")).performClick()
        pick("a")
        tap("model")
        level(1)
        tag("thinking").assert(state("Think high"))
        pick("b")
        tap("model")
        tag("thinking").assertDoesNotExist()
        tag("thinking-only").assertDoesNotExist()
        tap("all-models")
        tap("agent-none")
        tag("model-default")
            .assertTextEquals("Agent's default", "Agent none uses its own default model.")
            .performClick()
        tag("thinking").assertDoesNotExist()
        tag("model").assert(state("Agent none")).performClick()
        tap("all-models")
        tap("agent-fake")
        settle()
        tag("model").assert(state("Agent none"))
        tap("model-id-a")
        tag("model").assert(state("Agent fake, Name a")).performClick()
        tag("thinking").assert(state("Set by the agent"))
        level(1)
        level(0)
        dismiss()
        tag("message").performTextReplacement("first")
        fake.drop()
        fake.models["fake"] = listing(model("a", "high"))
        fake.connect()
        settle()
        tag("start").assertIsNotEnabled()
        text("The chosen model or thinking level is no longer offered. Choose another.")
            .assert(polite)
        tag("model").assert(state("Agent fake, Name a, low"))
        fake.drop()
        fake.models["fake"] = fullList
        fake.connect()
        settle()
        tag("start").assertIsNotEnabled()
        tap("model")
        pick("a")
        tap("model")
        level(1)
        level(0)
        dismiss()
        tag("start").assertIsEnabled()
        val starting = fake.hold("sessions.start")
        tap("start")
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("starting-pane"))
        starting.complete(Unit)
        settle()
        await(hasTestTag("conversation"))
        settle()
        tap("message")
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(1, fake.params("sessions.send").size)
        val switching = fake.hold("sessions.setModel")
        tap("model")
        level(1)
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("thinking"))
        dismiss()
        tag("model").assert(state("Agent fake, Name a, Think high, busy"))
        tag("stop").assertIsEnabled()
        fake.drop()
        fake.connect()
        switching.complete(Unit)
        settle()
        await(hasText("The connection was lost. The outcome is unknown."))
        assertEquals(1, fake.params("sessions.setModel").size)
        tap("stop")
        settle()
        val compacting = fake.hold("sessions.compact")
        menu()
        tap("menu-Details")
        tap("compact")
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("compact"))
        tag("compact").assertIsNotEnabled()
        compacting.complete(Unit)
        settle()
        tag("compact").assertDoesNotExist()
        assertEquals(1, fake.params("sessions.compact").size)
    }

    private fun withDefaultLevel(id: String) =
        model(id, "low", "high", default = true).changed { put("defaultThinkingLevel", "low") }

    @Test
    fun whatRunsWithoutAChoiceIsShownAndMarkedAndNothingIsSent() = runTest {
        val fake = openNewSession()
        fake.drop()
        fake.models["fake"] = listing(withDefaultLevel("a"), model("b", "high"))
        fake.connect()
        settle()
        tag("model").assert(state("Agent fake, Name a, Think low")).performClick()
        tag("thinking").assert(state("Think low"))
        compose.activityRule.scenario.recreate()
        await(hasTestTag("thinking"))
        tag("thinking").assert(state("Think low"))
        dismiss()
        tag("thinking").assertDoesNotExist()
        tag("message").performTextReplacement("first")
        tap("start")
        settle()
        val sent = fake.params("sessions.start").single()
        assertFalse("model" in sent)
        assertFalse("thinkingLevel" in sent)
    }

    @Test
    fun aLevelIsChosenTogetherWithTheModelThatRuns() = runTest {
        val fake = openNewSession()
        tap("model")
        level(1)
        dismiss()
        tag("message").performTextReplacement("first")
        tap("start")
        settle()
        val sent = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("a"), sent["model"])
        assertEquals(JsonPrimitive("high"), sent["thinkingLevel"])
    }

    @Test
    fun claudeCodesOldIdForItsDefaultCountsAsNoChoice() = runTest {
        open(0) {
            agents = catalogue(capable("claudecode", "models"))
            models["claudecode"] = listing(withDefaultLevel("a"))
            change(
                conversation("claudecode").sessionData {
                    put("model", "default")
                    put("thinkingLevel", JsonNull)
                }
            )
        }
        tap("message")
        tag("model").assert(state("Agent claudecode, Name a, Think low"))
    }

    private fun provided(id: String, provider: String, default: Boolean = false) =
        model(id, default = default).changed { put("provider", provider) }

    private suspend fun TestScope.openProviders(vararg models: JsonObject) {
        val fake = openNewSession()
        fake.drop()
        fake.models["fake"] = listing(*models)
        fake.connect()
        settle()
        tap("model")
        tap("all-models")
    }

    @Test
    fun aFewModelsShowEverySectionOpen() = runTest {
        openProviders(provided("a", "Alpha", default = true), provided("b", "Beta"))
        tag("provider-Alpha").assertContentDescriptionEquals("Alpha, 1 model")
        tag("model-id-a").assertTextEquals("Name a", "Default").assertIsSelected()
        tag("model-id-b").assertTextEquals("Name b")
        tap("provider-Beta")
        tag("model-id-b").assertDoesNotExist()
    }

    @Test
    fun manyModelsOpenTheSectionOfTheSelectedOneAndSearchNamesTheProvider() = runTest {
        openProviders(
            *Array(5) { provided("a$it", "Alpha") },
            *Array(5) { provided("b$it", "Beta", default = it == 1) },
        )
        tag("provider-Alpha")
            .assertContentDescriptionEquals("Alpha, 5 models")
            .assert(state("Closed"))
        tag("provider-Beta").assert(state("Open")).assertHeightIsAtLeast(48.dp)
        tag("model-id-a0").assertDoesNotExist()
        tag("model-id-b1").assertTextEquals("Name b1", "Default").assertIsSelected()
        tap("provider-Alpha")
        tag("model-id-a0").assertExists()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("provider-Alpha"))
        tag("provider-Alpha").assert(state("Open"))
        tag("model-search").performTextInput("a3 alpha")
        tag("found-fake-a3").assertTextEquals("Name a3", "Agent fake · Alpha")
        tag("model-id-b1").assertDoesNotExist()
        tag("agent-fake").assertDoesNotExist()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("found-fake-a3"))
        tag("model-search").performTextReplacement("nothing")
        text("No matching models").assertExists()
        tag("model-search").performTextReplacement("a3")
        tap("found-fake-a3")
        tag("model").assert(state("Agent fake, Name a3"))
    }

    private fun quick(id: String, vararg levels: String, default: Boolean = false) =
        model(id, *levels, default = default).changed { put("fast", true) }

    @Test
    fun fastModeStartsWithTheModelThatRunsAndEndsWithAnotherModel() = runTest {
        val fake = openNewSession()
        fake.drop()
        fake.models["fake"] = listing(quick("a", "low", default = true), model("b"))
        fake.connect()
        settle()
        tap("model")
        tag("fast").assertIsOff().performClick()
        tag("fast").assertIsOn()
        tag("model").assert(state("Agent fake, Name a, fast mode"))
        tap("short-fake-b")
        tap("model")
        tag("fast").assertDoesNotExist()
        tap("short-fake-a")
        tap("model")
        tag("fast").assertIsOff().performClick()
        dismiss()
        tag("message").performTextReplacement("first")
        tap("start")
        settle()
        val sent = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("a"), sent["model"])
        assertEquals(JsonPrimitive(true), sent["fast"])
    }

    @Test
    fun piOffersFastBesideEffortAndKeepsItWhenEffortChanges() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("pi", "models"))
                models["pi"] = listing(quick("a", "low", "high", default = true), model("b"))
                change(conversation("pi"))
            }
        tap("message")
        tap("model")
        text("Faster answers may cost more").assertExists()
        tag("fast").assertIsOff().performClick()
        settle()
        level(0)
        settle()
        tag("fast").assertIsOn()
        assertEquals(
            listOf(setModel("s", "a", "high", true).params, setModel("s", "a", "low").params),
            fake.params("sessions.setModel"),
        )
        tap("short-pi-b")
        settle()
        tap("model")
        tag("fast").assertDoesNotExist()
    }

    @Test
    fun claudeCodeCanChangeSpeedInARunningSessionAndCodexCannot() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("claudecode", "models"), capable("codex", "models"))
                models["claudecode"] = listing(quick("a", "high", default = true), quick("b"))
                models["codex"] = listing(quick("a", "high", default = true))
                change(conversation("codex"))
            }
        tap("message")
        tap("model")
        text("Think high").assertExists()
        tag("thinking").assertDoesNotExist()
        tag("fast").assertDoesNotExist()
        dismiss()
        fake.change(conversation("claudecode"))
        settle()
        tap("model")
        tap("fast")
        settle()
        tag("fast").assertIsOn()
        tap("short-claudecode-b")
        settle()
        tap("model")
        tag("fast").assertIsOn().performClick()
        settle()
        assertEquals(
            listOf(
                setModel("s", "a", "high", true).params,
                setModel("s", "b", null, true).params,
                setModel("s", "b", null, false).params,
            ),
            fake.params("sessions.setModel"),
        )
    }

    @Test
    fun aNewSessionStartsWithUltracodeAndAStarredModelOfAnotherAgent() = runTest {
        val fake =
            openNewSession(catalogue(capable("claudecode", "models"), capable("fake", "models"))) {
                models["claudecode"] = listing(model("k", default = true))
                favorites(
                    buildJsonObject {
                        put("agent", "fake")
                        put("model", "b")
                        put("name", "Name b")
                    }
                )
            }
        tap("model")
        tap("all-models")
        tap("agent-claudecode")
        settle()
        tap("model-id-k")
        settle()
        tap("model")
        tag("ultracode").assertIsOff().performClick()
        tag("model").assert(state("Agent claudecode, Name k, Ultracode"))
        dismiss()
        tag("message").performTextReplacement("first")
        tap("start")
        settle()
        assertEquals(JsonPrimitive(true), fake.params("sessions.start").single()["ultracode"])
    }

    @Test
    fun aStarredModelOfAnotherAgentChoosesBoth() = runTest {
        val fake =
            openNewSession(catalogue(capable("claudecode", "models"), capable("fake", "models"))) {
                models["claudecode"] = listing(model("k", default = true))
                favorites(
                    buildJsonObject {
                        put("agent", "fake")
                        put("model", "b")
                        put("name", "Name b")
                    }
                )
            }
        tap("model")
        tap("all-models")
        tap("agent-claudecode")
        settle()
        tap("model-id-k")
        settle()
        tap("model")
        tap("ultracode")
        tap("all-models")
        tap("agent-starred")
        settle()
        tap("starred-fake-b")
        settle()
        tag("model").assert(state("Agent fake, Name b")).performClick()
        tag("ultracode").assertDoesNotExist()
        dismiss()
        tag("message").performTextReplacement("first")
        tap("start")
        settle()
        val sent = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("fake"), sent["agent"])
        assertEquals(JsonPrimitive("b"), sent["model"])
        assertFalse("ultracode" in sent)
    }
}
