package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ModelControlsTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun tap(value: String) = tag(value).performClick()

    private fun state(value: String) =
        SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, value)

    private val polite =
        SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)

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
        tag("model")
            .assertIsNotEnabled()
            .assertContentDescriptionEquals("Model")
            .assert(state("a · high, busy"))
        tag("thinking").assertDoesNotExist()
        tag("context").assertDoesNotExist()
        held.complete(Unit)
        settle()
        text("The agent does not offer this.").assert(polite)
        val count = fake.params("agents.list").size
        tap("retry-models")
        settle()
        assertEquals(count, fake.params("agents.list").size)
        tag("model").assertIsEnabled().assert(state("a · high")).performClick()
        tag("model-id-a").assertDoesNotExist()
        tag("model-gone").assertTextEquals("a").assertIsSelected().assertIsNotEnabled()
        tag("model-default").assertTextEquals("Agent's default").assertIsNotSelected()
        tag("model-id-b")
            .assertTextContains("Bhidden character U+202E")
            .assertTextContains("hellohidden character U+200B")
            .performClick()
        settle()
        assertEquals(setModel("s", "b", null).params, fake.params("sessions.setModel").single())
        tag("thinking").assert(state("Not set"))
        fake.change(conversation().sessionData { put("model", "b") })
        settle()
        tag("thinking").assert(state("high")).performClick()
        tag("thinking-id-high").assertDoesNotExist()
        tag("thinking-gone").assertTextEquals("high").assertIsSelected().assertIsNotEnabled()
        tap("thinking-id-low")
        settle()
        assertEquals(setModel("s", "b", "low").params, fake.params("sessions.setModel").last())
        fake.models["fake"] = listing()
        fake.drop()
        settle()
        tag("model").assertDoesNotExist()
        fake.connect()
        settle()
        tap("model")
        tag("model-id-b").assertDoesNotExist()
        tap("model-default")
        settle()
        assertEquals(setModel("s", null, null).params, fake.params("sessions.setModel").last())
    }

    @Test
    fun aModelChangeKeepsOnlyAnOfferedLevelAndBothWaitForTheReply() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("fake", "models"))
                models["fake"] = fullList
                change(conversation(state = "working"))
            }
        tag("model").assert(state("Name a")).performClick()
        tag("model-default").assertDoesNotExist()
        tag("model-id-a").assertTextEquals("Name a", "Default").assertIsSelected()
        tag("model-id-b").assertTextEquals("Name b").assertIsNotSelected()
        val held = fake.hold("sessions.setModel")
        tap("model-id-b")
        settle()
        tag("model").assertIsNotEnabled().assert(state("Name b, busy"))
        tag("thinking")
            .assertIsNotEnabled()
            .assertContentDescriptionEquals("Thinking")
            .assert(state("Think high, busy"))
        tag("stop").assertIsEnabled()
        held.complete(Unit)
        settle()
        assertEquals(setModel("s", "b", "high").params, fake.params("sessions.setModel").single())
        fake.failNext("sessions.setModel", "model_unavailable", "not\tavailable")
        tap("thinking")
        tap("thinking-id-high")
        settle()
        text("not?available").assert(polite)
        tag("thinking").assert(state("Think high"))
        tap("model")
        tap("model-id-c")
        settle()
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
        tag("model").assertDoesNotExist()
        tag("context").assertDoesNotExist()
        fake.change(conversation("meter"))
        settle()
        tag("context").assertContentDescriptionEquals("Context: not known yet").performClick()
        text("Shown after the agent's first reply").assertExists()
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
        text("42% of the context used").assertExists()
        text("84,000 of 200,000 tokens").assertExists()
        tap("close-context")
        tag("context").assertContentDescriptionEquals("Context: 42% used")
        fake.change(usage(207, 200))
        settle()
        tag("context").assertContentDescriptionEquals("Context: 104% used")
        fake.change(usage(MAX_SAFE_INTEGER, 1))
        settle()
        tag("context")
            .assertContentDescriptionEquals("Context: 900719925474099100% used")
            .performClick()
        text("9,007,199,254,740,991 of 1 tokens").assertExists()
        tap("close-context")
        fake.change(conversation("only"))
        settle()
        tag("context").assertContentDescriptionEquals("Compact").performClick()
        text("Shown after the agent's first reply").assertDoesNotExist()
        tag("compact").assertIsEnabled()
        tap("close-context")
        fake.change(conversation("both", "idle"))
        settle()
        tap("context")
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

    private suspend fun TestScope.openNewSession(): FakeMachine {
        val app = compose.activity.application as ScriptedApp
        val fake =
            FakeMachine(
                backgroundScope,
                agents = catalogue(capable("fake", "models", "compact"), agentEntry("none")),
            )
        fake.models["fake"] = fullList
        fake.connect()
        val scope = backgroundScope
        val dispatcher = StandardTestDispatcher(testScheduler)
        app.sessions = { _, project -> MachineSessions(fake, "office", scope, project, dispatcher) }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("open-m"))
        tap("open-m")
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
        await(hasTestTag("new-session-pane"))
        settle()
        assertEquals(2, fake.params("agents.models").size)
        tag("model").assertIsEnabled().assert(state("Name restored"))
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun newChoicesResetAndRotationNeverRepeatsAWrite() = runTest {
        val fake = openNewSession()
        tag("model").assert(state("Name a")).performClick()
        tap("model-id-a")
        tap("thinking")
        tap("thinking-id-high")
        tap("model")
        tap("model-id-b")
        tag("thinking").assert(state("Not set"))
        tap("new-agent")
        tap("agent-none")
        tag("model").assertDoesNotExist()
        tap("new-agent")
        tap("agent-fake")
        settle()
        tag("model").assert(state("Name a")).performClick()
        tap("model-id-a")
        tap("thinking")
        tap("thinking-id-low")
        tag("message").performTextReplacement("first")
        fake.drop()
        fake.models["fake"] = listing(model("a", "high"))
        fake.connect()
        settle()
        tag("start").assertIsNotEnabled()
        text("The chosen model or thinking level is no longer offered. Choose another.")
            .assert(polite)
        tag("thinking").assert(state("low"))
        fake.drop()
        fake.models["fake"] = fullList
        fake.connect()
        settle()
        tag("start").assertIsNotEnabled()
        tap("thinking")
        tap("thinking-id-low")
        tag("start").assertIsEnabled()
        val starting = fake.hold("sessions.start")
        tap("start")
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("starting"))
        tag("thinking").assertIsNotEnabled().assert(state("Think low, busy"))
        starting.complete(Unit)
        settle()
        await(hasTestTag("conversation"))
        settle()
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(1, fake.params("sessions.send").size)
        val switching = fake.hold("sessions.setModel")
        tap("thinking")
        tap("thinking-id-high")
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("thinking"))
        tag("thinking").assertIsNotEnabled()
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
        tap("context")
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
        tag("model").assert(state("Name a"))
        tag("thinking").assert(state("Think low")).performClick()
        tag("thinking-id-low").assertTextEquals("Think low", "Default").assertIsSelected()
        tag("thinking-id-high").assertTextEquals("Think high").assertIsNotSelected()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("thinking-id-low"))
        compose
            .onNode(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Thinking"))
            .performSemanticsAction(SemanticsActions.Dismiss)
        settle()
        tag("thinking-id-low").assertDoesNotExist()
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
        tap("thinking")
        tap("thinking-id-high")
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
        tag("model").assert(state("Name a"))
        tag("thinking").assert(state("Think low"))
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
    }

    @Test
    fun aFewModelsShowEverySectionOpenWithoutASearch() = runTest {
        openProviders(provided("a", "Alpha", default = true), provided("b", "Beta"))
        tag("model-search").assertDoesNotExist()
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
        tag("model-id-a3").assertTextEquals("Name a3", "Alpha")
        tag("model-id-b1").assertDoesNotExist()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("model-id-a3"))
        tag("model-search").performTextReplacement("nothing")
        text("No matching models").assertExists()
        tag("model-search").performTextReplacement("a3")
        tap("model-id-a3")
        tag("model").assert(state("Name a3"))
    }
}
