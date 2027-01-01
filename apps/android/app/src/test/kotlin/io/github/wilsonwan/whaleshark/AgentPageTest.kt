package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AddedModel
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentPreference
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.CHANGED_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ModelPreferencesTest {
    @Test
    fun quickRepliesDefaultToClaudeCodeAndOpenCodeUnlessChanged() {
        for (agent in listOf("claudecode", "opencode", "codex", "pi", "other")) {
            assertEquals(
                agent in listOf("claudecode", "opencode"),
                quickRepliesEnabled(agent, emptyMap()),
            )
            for (enabled in listOf(true, false)) assertEquals(
                enabled,
                quickRepliesEnabled(agent, mapOf(agent to enabled)),
            )
        }
    }

    private fun model(id: String, provider: String? = null, added: Boolean = false) =
        AgentModel(id, "Name $id", null, false, emptyList(), null, provider, added = added)

    private val models =
        listOf(
            model("a", "One"),
            model("b", "Two"),
            model("c", "One"),
            model("d", "Two"),
            model("x", added = true),
        )

    private fun ids(list: List<AgentModel>) = list.map { it.id }

    @Test
    fun theSavedOrderAppliesInsideEachGroupAndGroupsKeepTheirPlace() {
        assertEquals(listOf("a", "c", "b", "d", "x"), ids(orderedModels(models, emptyList())))
        assertEquals(
            listOf("c", "a", "d", "b", "x"),
            ids(orderedModels(models, listOf("d", "c"))),
        )
        assertEquals(ADDED_GROUP, models.last().group)
    }

    @Test
    fun pickersLeaveOutHiddenModelsButTheOneInUse() {
        val preference = AgentPreference(hidden = listOf("a", "b"), order = listOf("d"))
        assertEquals(listOf("c", "d"), ids(pickerModels(models, preference, null)))
        assertEquals(listOf("a", "c", "d"), ids(pickerModels(models, preference, "a")))
        assertEquals(models, pickerModels(models, null, null))
        val agents =
            listOf("on", "off").map {
                Agent(it, it, AgentState.READY, null, null, emptyList(), false)
            }
        val off = mapOf("off" to AgentPreference(off = true))
        assertEquals(listOf("on"), offeredAgents(agents, off, null).map { it.id })
        assertEquals(listOf("on", "off"), offeredAgents(agents, off, "off").map { it.id })
    }

    @Test
    fun anAgentLimitedToSomeModelsShowsOnlyThoseAndTheOneInUse() {
        val limited = AgentPreference(hidden = listOf("b"), only = listOf("a", "b"))
        assertEquals(listOf("a"), ids(pickerModels(models, limited, null)))
        assertEquals(listOf("a", "c"), ids(pickerModels(models, limited, "c")))
        assertEquals(listOf("a", "b", "c"), limited.shown(listOf("b", "c"), true).only)
        val less = limited.shown(listOf("a"), false)
        assertEquals(listOf("b"), less.only)
        assertEquals(listOf("b", "a"), less.hidden)
        assertEquals(AgentPreference(), limited.shownAll())
        val added = limited.adding(models, "y", "") as Adding.Added
        assertEquals(listOf("a", "b", "y"), added.preference.only)
        assertEquals(limited.only, added.preference.removed("y").only)
    }

    @Test
    fun addedModelsFollowThePreferenceBeforeTheListIsReadAgain() {
        val listed = listOf(model("p/a", "Pea"), model("p/b", "Pea"), model("old", added = true))
        val preference =
            AgentPreference(added = listOf(AddedModel("p/new", "New")), hidden = listOf("p/b"))
        val merged = withAdded(listed, preference)
        assertEquals(listOf("p/a", "p/b", "p/new"), ids(merged))
        assertEquals("Pea", merged.last().provider)
        assertEquals("New", merged.last().name)
        assertEquals(listed, withAdded(listed, null))
        assertEquals(listOf("p/a", "p/new"), ids(pickerModels(listed, preference, null)))
    }

    @Test
    fun aFullListOffersAnAdditionOnceTheServerListsIt() {
        val listed =
            List(ProtocolLimits.MAX_MODELS - 2) { model("m$it") } +
                model("listed") +
                model("default").copy(default = true)
        val before = AgentPreference(added = listOf(AddedModel("listed")))
        val saved = (before.adding(listed, "extra", "") as Adding.Added).preference
        val preview = withAdded(listed, saved)
        assertEquals(ProtocolLimits.MAX_MODELS, preview.size)
        assertEquals(listOf("listed", "default", "extra"), ids(preview.takeLast(3)))
        assertFalse("extra" in ids(pickerModels(listed, saved, null)))
        val reloaded = listed.dropLast(3) + listed.takeLast(2) + model("extra", added = true)
        val picker = pickerModels(reloaded, saved, null)
        val selected = picker.single { it.id == "extra" }
        assertTrue(ModelChoice().switchTo(selected).offeredBy(reloaded))
        assertEquals("default", startingModel(picker, saved)?.id)
    }

    @Test
    fun addingADisplacedModelAfterHideAllShowsItAgain() {
        val listed = List(ProtocolLimits.MAX_MODELS - 1) { model("m$it") } + model("last")
        val hidden = AgentPreference().shown(ids(listed), false)
        val first = (hidden.adding(listed, "extra", "") as Adding.Added).preference
        val displaced = withAdded(listed, first)
        val next = (first.adding(displaced, "last", "") as Adding.Added).preference
        assertEquals(
            listOf("last", "extra"),
            ids(pickerModels(withAdded(listed, next), next, null)),
        )
    }

    @Test
    fun aModelMovesOnlyInsideItsGroup() {
        val start = AgentPreference()
        assertEquals(listOf("c", "a", "b", "d", "x"), start.moved(models, "c", -1)?.order)
        assertNull(start.moved(models, "a", -1))
        assertNull(start.moved(models, "c", 1))
        assertNull(start.moved(models, "x", -1))
    }

    @Test
    fun addingRefusesWhatTheAgentListsOrWasAdded() {
        val start = AgentPreference(added = listOf(AddedModel("x")))
        fun refusal(id: String, name: String = "") =
            (start.adding(models, id, name) as? Adding.Refused)?.reason
        assertEquals("Enter the model's id.", refusal(" "))
        assertNotNull(refusal("has space"))
        assertEquals("You already added this model.", refusal("x"))
        assertEquals("The agent already lists this model.", refusal("a"))
        assertNotNull(refusal("y", "n".repeat(201)))
        val added = start.adding(models, " y ", " Mine ") as Adding.Added
        assertEquals(listOf(AddedModel("x"), AddedModel("y", "Mine")), added.preference.added)
        val full = AgentPreference(added = List(20) { AddedModel("m$it") })
        assertTrue(full.adding(models, "y", "") is Adding.Refused)
    }

    @Test
    fun removingAnAddedModelForgetsItEverywhere() {
        val start =
            AgentPreference(
                added = listOf(AddedModel("x", "Old")),
                hidden = listOf("x"),
                order = listOf("x"),
                startWith = "x",
            )
        assertEquals(listOf(AddedModel("x", "New")), start.renamed("x", " New ").added)
        assertEquals(listOf(AddedModel("x")), start.renamed("x", " ").added)
        assertEquals(AgentPreference(), start.removed("x"))
    }

    @Test
    fun theStartingModelIsTheSavedOneWhileListedElseTheAgentsOwn() {
        val own = models.map { if (it.id == "b") it.copy(default = true) else it }
        assertEquals("b", startingModel(own, null)?.id)
        assertEquals("d", startingModel(own, AgentPreference(startWith = "d"))?.id)
        assertEquals("b", startingModel(own, AgentPreference(startWith = "gone"))?.id)
        assertEquals("a", startingModel(models, null)?.id)
        assertEquals("12 models, 9 shown, 1 favourite", modelsSummary(12, 9, 1))
        assertEquals(listOf("a"), AgentPreference().shown(listOf("a", "a"), false).hidden)
        assertEquals(
            emptyList<String>(),
            AgentPreference(hidden = listOf("a")).shown(listOf("a"), true).hidden,
        )
    }
}

class AgentPageTest : ShellFixture() {
    private val withReplies =
        FakeMachine.settings("quickReplies" to buildJsonObject { put("pi", false) })

    @Test
    fun quickRepliesChangeOnlyThisAgent() = runTest {
        val fake =
            connected(
                withReplies,
                listOf("quick-replies", CHANGED_SETTINGS),
                capable("fake", "steer", "sideChat"),
            )
        tag("quick-replies")
            .assertIsOff()
            .assertTextContains("Quick replies while it works")
            .assertTextContains(
                "Codex and Pi read the whole conversation again for each quick reply, which can cost much more."
            )
            .performClick()
        settle()
        tag("quick-replies").assertIsOn()
        assertEquals(
            """{"quickReplies":{"pi":false,"fake":true}}""",
            fake.params("settings.update").single().toString(),
        )
    }

    @Test
    fun namesTheChangedQuickReplyWhenSupported() = runTest {
        val fake =
            connected(
                withReplies,
                listOf("quick-replies", "changed-quick-replies"),
                capable("fake", "steer", "sideChat"),
            )
        tag("quick-replies").performClick()
        settle()
        val update = fake.params("settings.update").single()
        assertEquals("""{"quickReplies":["fake"]}""", update["changed"].toString())
        assertEquals("""{"pi":false,"fake":true}""", update["quickReplies"].toString())
    }

    @Test
    fun rejectedQuickReplyChangeExplainsWhyAndAllowsRetry() = runTest {
        val fake =
            connected(withReplies, listOf("quick-replies"), capable("fake", "steer", "sideChat"))
        fake.failNext("settings.update", "permission_denied", "Cannot change quick replies")
        tag("quick-replies").performClick()
        settle()
        tag("quick-replies").assertIsOff()
        compose.onNodeWithText("Cannot change quick replies").assertIsDisplayed()
        tag("quick-replies").performClick()
        settle()
        tag("quick-replies").assertIsOn()
        compose.onNodeWithText("Cannot change quick replies").assertDoesNotExist()
    }

    @Test
    fun olderServersOfferNoQuickReplies() = runTest {
        connected(withReplies, agent = capable("fake", "steer", "sideChat"))
        tag("quick-replies").assertDoesNotExist()
    }

    @Test
    fun serversWithoutTheSettingOfferNoSwitch() = runTest {
        connected(
            FakeMachine.settings(),
            listOf("quick-replies"),
            capable("fake", "steer", "sideChat"),
        )
        tag("quick-replies").assertDoesNotExist()
    }

    @Test
    fun quickRepliesNeedSteering() = runTest {
        connected(withReplies, listOf("quick-replies"), capable("fake", "sideChat"))
        tag("quick-replies").assertDoesNotExist()
    }

    @Test
    fun quickRepliesNeedSideChat() = runTest {
        connected(withReplies, listOf("quick-replies"), capable("fake", "steer"))
        tag("quick-replies").assertDoesNotExist()
    }

    private suspend fun TestScope.asksForUsage(limits: Boolean = true): FakeMachine {
        val settings = FakeMachine.settings("usageSources" to buildJsonObject { put("pi", false) })
        return connected(settings, listOf("usage-choice")) {
            usage.outside = listOf(usage.outside("fake", "Fixture", limits = limits))
        }
    }

    @Test
    fun usageOutsideWhalesharkIsOffUntilItIsAllowed() = runTest {
        val fake = asksForUsage()
        tag("usage-sources")
            .assertIsOff()
            .assertTextContains("Usage outside Whaleshark")
            .assertTextContains(
                "Reads the conversations that Fixture saved by itself, and asks it for the limits of your plan. Sessions in Whaleshark always count."
            )
            .performClick()
        settle()
        tag("usage-sources").assertIsOn().performClick()
        settle()
        tag("usage-sources").assertIsOff()
        assertEquals(
            listOf(true, false).map {
                """{"usageSources":{"pi":false,"fake":$it},"changed":{"usageSources":["fake"]}}"""
            },
            fake.params("settings.update").map { it.toString() },
        )
    }

    @Test
    fun theUsageSwitchNamesOnlyWhatTheAgentHasAndSaysWhyItFailed() = runTest {
        val fake = asksForUsage(limits = false)
        fake.failNext("settings.update", "internal", "The disk is full")
        tag("usage-sources")
            .assertTextContains(
                "Reads the conversations that Fixture saved by itself. Sessions in Whaleshark always count."
            )
            .performClick()
        settle()
        tag("usage-sources").assertIsOff()
        compose.onNodeWithText("The disk is full").assertExists()
    }

    @Test
    fun anAgentWithNothingToReadHasNoUsageSwitch() = runTest {
        connected(
            FakeMachine.settings("usageSources" to buildJsonObject {}),
            listOf("usage-choice"),
        )
        tag("usage-sources").assertDoesNotExist()
    }

    @Test
    fun anOlderServerHasNoUsageSwitch() = runTest {
        val fake = connected(FakeMachine.settings())
        tag("usage-sources").assertDoesNotExist()
        assertTrue(fake.params("usage.sources").isEmpty())
    }

    @Test
    fun aFreshModelSheetLeavesThePreviousFailureBehind() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        tag("agent-add").performScrollTo().performClick()
        tag("add-model-id").performTextInput("mine/two")
        fake.failNext("settings.update", "timed_out", "Model refused.")
        tag("added-save").performClick()
        settle()
        val error = hasText("Model refused.") and hasAnyAncestor(isDialog())
        compose.onNode(error).assertExists()
        dismissSheet("Add a model")
        settle()
        tag("agent-add").performScrollTo().performClick()
        settle()
        tag("add-model-id").assertExists()
        compose.onNode(error).assertDoesNotExist()
    }

    @Test
    fun aRefusedModelKeepsBothFieldsForRetry() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        tag("agent-add").performScrollTo().performClick()
        tag("add-model-id").performTextInput("mine/two")
        tag("add-model-name").performTextInput("Mine")
        fake.failNext("settings.update", "timed_out", "no")
        tag("added-save").performClick()
        settle()
        tag("add-model-id").assertTextContains("mine/two")
        tag("add-model-name").assertTextContains("Mine")
        tag("added-save").performClick()
        settle()
        tag("add-model-id").assertDoesNotExist()
    }

    @Test
    fun theAgentPageAndItsTypedModelStayWhileTheAgentsAreReadAgain() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        tag("agent-add").performScrollTo().performClick()
        tag("add-model-id").performTextInput("mine/two")
        val held = fake.hold("agents.list")
        val sessions = shell.machines.value!!.single().sessions!!
        compose.runOnIdle {
            sessions.agents.refresh(checkNotNull(sessions.connection), fresh = true)
        }
        settle()
        tag("agent-page").assertExists()
        tag("add-model-id").assertTextContains("mine/two")
        held.complete(Unit)
        settle()
        tag("agent-page").assertExists()
        tag("add-model-id").assertTextContains("mine/two")
    }

    private suspend fun TestScope.connected(
        settings: JsonObject,
        features: List<String> = emptyList(),
        agent: JsonObject = capable("fake", "models"),
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), settings),
            )
        fake.features += features
        fake.agents = catalogue(agent)
        fake.prepare()
        fake.models["fake"] = listing(model("a", default = true), model("b"), model("c"))
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        openSettings("agents")
        settle()
        tag("agent-${agent.getValue("id").jsonPrimitive.content}").performClick()
        settle()
        return fake
    }

    private fun TestScope.advanced() {
        tag("agent-page-list").performScrollToNode(hasTestTag("agent-advanced"))
        tag("agent-advanced").performClick()
        settle()
    }

    @Test
    fun launchDraftSurvivesARefusalAndDoesNotSaveWhileBusyOrDisconnected() = runTest {
        val fake =
            connected(
                FakeMachine.settings("agentPreferences" to buildJsonObject {}),
                listOf("agent-launch"),
                capable("codex"),
            ) {
                answers("agents.getLaunch") {
                    buildJsonObject {
                        put("command", JsonNull)
                        putJsonArray("args") {}
                    }
                }
                answers("agents.setLaunch") { JsonObject(it - "agent") }
            }
        tag("launch-command").assertDoesNotExist()
        advanced()
        tag("launch-command").performTextInput("../tool")
        tag("launch-save").assertIsNotEnabled()
        tag("launch-command").performTextReplacement("/opt/tool")
        tag("launch-add").performScrollTo().performClick()
        tag("launch-argument-0").performTextInput("  'two words'  ")
        fake.failNext("agents.setLaunch", "invalid_params", "Use a local path.")
        tag("launch-save").performScrollTo().performClick()
        settle()
        compose.onNodeWithText("Use a local path.").assertExists()
        tag("launch-command").assertTextContains("/opt/tool")
        val sent = fake.params("agents.setLaunch").single()
        assertEquals(JsonArray(listOf(JsonPrimitive("  'two words'  "))), sent["args"])
        val held = fake.stall("agents.setLaunch")
        tag("launch-save").performScrollTo().performClick()
        settle()
        tag("launch-save").assertIsNotEnabled()
        fake.drop()
        settle()
        tag("agent-page").assertDoesNotExist()
        held.complete(Unit)
    }

    @Test
    fun theSettingsFolderEditsOnlyItsPlainVariable() = runTest {
        val prefs =
            Json.parseToJsonElement(
                """{"codex":{"env":[{"name":"CODEX_HOME","value":"/old"},{"name":"KEY","secret":true}]}}"""
            )
        val fake =
            connected(
                FakeMachine.settings("agentPreferences" to prefs),
                listOf(CHANGED_SETTINGS),
                capable("codex"),
            )
        advanced()
        tag("settings-folder").assertTextContains("/old")
        tag("settings-folder").performTextReplacement("relative")
        tag("folder-save").assertIsNotEnabled()
        tag("settings-folder").performTextReplacement("/personal settings")
        tag("folder-save").performScrollTo().performClick()
        settle()
        val params = fake.params("settings.update").single()
        assertEquals(
            JsonArray(listOf(JsonPrimitive("codex/env/CODEX_HOME"))),
            params.getValue("changed").jsonObject["agentPreferences"],
        )
        val saved = params.getValue("agentPreferences").jsonObject.getValue("codex").jsonObject
        assertEquals(
            Json.parseToJsonElement(
                """[{"name":"KEY","secret":true},{"name":"CODEX_HOME","value":"/personal settings"}]"""
            ),
            saved["env"],
        )
        assertTrue(fake.params("agents.setSecret").isEmpty())
    }

    @Test
    fun anOlderServerStillEditsVariablesAndKeepsOtherFields() = runTest {
        val prefs =
            Json.parseToJsonElement("""{"fake":{"later":1,"env":[{"name":"KEY","secret":true}]}}""")
        val fake =
            connected(FakeMachine.settings("agentPreferences" to prefs), listOf(CHANGED_SETTINGS)) {
                answers("agents.setSecret") { buildJsonObject {} }
            }
        advanced()
        tag("launch-command").assertDoesNotExist()
        tag("variable-edit-KEY").performScrollTo().performClick()
        fun field() = tag("variable-value").fetchSemanticsNode().config
        assertEquals("", field()[SemanticsProperties.EditableText].text)
        tag("variable-value").performTextInput("replacement-token")
        val masked = field()
        assertTrue(masked.contains(SemanticsProperties.Password))
        assertFalse(masked.contains(SemanticsActions.CopyText))
        assertEquals(
            passwordDots("replacement-token".length),
            masked[SemanticsProperties.EditableText].text,
        )
        tag("variable-save").performScrollTo().performClick()
        settle()
        val secret = fake.params("agents.setSecret").single()
        assertEquals(JsonPrimitive("KEY"), secret["name"])
        assertEquals(JsonPrimitive("fake"), secret["agent"])
        assertEquals(JsonPrimitive("replacement-token"), secret["value"])
        tag("variable-add").performScrollTo().performClick()
        tag("variable-secret").assertIsOn()
        tag("variable-name").performTextInput("1BAD")
        tag("variable-save").assertIsNotEnabled()
        tag("variable-name").performTextReplacement("KEY")
        compose.onNodeWithText("KEY is already set.").assertExists()
        tag("variable-name").performTextReplacement("REGION")
        tag("variable-value").performTextInput("discard-me")
        tag("variable-secret").performScrollTo().performClick()
        assertFalse(field().contains(SemanticsProperties.Password))
        assertEquals("", field()[SemanticsProperties.EditableText].text)
        tag("variable-value").performTextInput("west")
        tag("variable-save").performScrollTo().performClick()
        settle()
        val params = fake.params("settings.update").single()
        assertFalse("replacement-token" in params.toString())
        assertEquals(JsonPrimitive(1), fake.preferences().getValue("fake").jsonObject["later"])
        assertEquals(
            JsonArray(listOf(JsonPrimitive("fake/env/REGION"))),
            params.getValue("changed").jsonObject["agentPreferences"],
        )
    }

    private fun TestScope.settle() {
        repeat(4) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
    }

    private fun FakeMachine.preferences() =
        params("settings.update").last().getValue("agentPreferences").jsonObject

    @Test
    fun reconnectingKeepsTheModelWhenTheSaveWasInterrupted() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        tag("agent-add").performScrollTo().performClick()
        settle()
        tag("add-model-id").performTextInput("mine/one")
        tag("add-model-name").performTextInput("Mine")
        val held = fake.stall("settings.update")
        tag("added-save").performClick()
        settle()
        assertEquals(1, fake.params("settings.update").size)
        fake.drop()
        settle()
        tag("agent-page").assertDoesNotExist()
        held.complete(Unit)
        fake.connect()
        settle()
        tag("add-model-id").assertTextContains("mine/one")
        tag("add-model-name").assertTextContains("Mine")
        tag("added-save").assertIsEnabled()
        dismissSheet("Add a model")
        settle()
        tag("agent-add").performScrollTo().performClick()
        settle()
        compose.onNodeWithText("mine/one").assertDoesNotExist()
        fake.drop()
        settle()
        fake.connect()
        settle()
        dismissSheet("Add a model")
        tag("back").performClick()
        settle()
        tag("agent-fake").performClick()
        settle()
        tag("agent-page").assertExists()
        tag("add-model-id").assertDoesNotExist()
    }

    @Test
    fun aModelSavedWhileTheConnectionOrTheScreenWasLostClosesItsForm() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        fun add(id: String) {
            tag("agent-add").performScrollTo().performClick()
            settle()
            tag("add-model-id").performTextInput(id)
            tag("added-save").performClick()
            settle()
        }
        val lost = fake.hold("settings.update")
        add("mine/one")
        fake.drop()
        settle()
        lost.complete(Unit)
        fake.connect()
        settle()
        tag("agent-page").assertExists()
        tag("add-model-id").assertDoesNotExist()

        val turned = fake.hold("settings.update")
        add("mine/two")
        compose.activityRule.scenario.recreate()
        settle()
        tag("add-model-id").assertTextContains("mine/two")
        turned.complete(Unit)
        settle()
        tag("add-model-id").assertDoesNotExist()
        tag("agent-model-mine/two").performScrollTo().assertExists()
    }

    @Test
    fun anAgentIsTurnedOffAndItsModelsHiddenMovedAndAdded() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        tag("agent-page").assertExists()
        compose.onNodeWithText("3 models, 3 shown, 0 favourites").assertExists()
        tag("agent-on").assertIsOn().performClick()
        settle()
        assertEquals("""{"fake":{"off":true}}""", fake.preferences().toString())
        tag("agent-on").assertIsOff()
        tag("agent-show-b")
            .performScrollTo()
            .assert(hasContentDescription("in the picker", substring = true))
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.ToggleableState))
            .assert(hasClickAction())
            .performClick()
        settle()
        assertEquals("""{"fake":{"off":true,"hidden":["b"]}}""", fake.preferences().toString())
        compose.onNodeWithText("3 models, 2 shown, 0 favourites").assertExists()
        tag("agent-model-c").performScrollTo()
        val moved =
            compose
                .onNode(hasContentDescription("Move Name c"))
                .fetchSemanticsNode()
                .config[androidx.compose.ui.semantics.SemanticsActions.CustomActions]
                .first { it.label == "Move up" }
                .action()
        assertTrue(moved)
        settle()
        assertEquals(
            """["a","c","b"]""",
            fake.preferences().getValue("fake").jsonObject.getValue("order").toString(),
        )
        tag("agent-add").performScrollTo().performClick()
        settle()
        tag("added-save").performClick()
        settle()
        compose.onNodeWithText("Enter the model's id.").assertExists()
        tag("add-model-id").performTextInput("a")
        compose.onNodeWithText("Enter the model's id.").assertDoesNotExist()
        tag("added-save").performClick()
        settle()
        compose.onNodeWithText("The agent already lists this model.").assertExists()
        tag("add-model-id").performTextReplacement("mine/one")
        tag("add-model-name").performTextInput("Mine")
        tag("added-save").performClick()
        settle()
        assertEquals(
            """[{"id":"mine/one","name":"Mine"}]""",
            fake.preferences().getValue("fake").jsonObject.getValue("added").toString(),
        )
        tag("agent-start-with").performScrollTo().performClick()
        settle()
        tag("start-with-c").performClick()
        settle()
        assertEquals(
            JsonPrimitive("c"),
            fake.preferences().getValue("fake").jsonObject.getValue("startWith"),
        )
    }

    @Test
    fun hidingAModelKeepsTheVariablesOfEveryAgent() = runTest {
        val example =
            checkNotNull(FakeMachine::class.java.getResourceAsStream("/protocol-examples.json"))
                .bufferedReader()
                .use { Json.parseToJsonElement(it.readText()).jsonObject }
                .getValue("agentPreferencesSave")
                .jsonObject
        val fake = connected(FakeMachine.settings("agentPreferences" to example.getValue("saved")))
        tag("agent-show-b").performScrollTo().performClick()
        settle()
        assertEquals(example.getValue("sent"), fake.preferences())
        assertFalse("changed" in fake.params("settings.update").last())
    }

    @Test
    fun hidingAModelOnlyChangesThatAgentEvenWithAnotherAgentInTheOldList() = runTest {
        val before = Json.parseToJsonElement("""{"other":{"startWith":"c"}}""")
        val fake =
            connected(
                FakeMachine.settings("agentPreferences" to before),
                listOf(CHANGED_SETTINGS),
            )
        tag("agent-show-b").performScrollTo().performClick()
        settle()
        val update = fake.params("settings.update").single()
        assertEquals("""{"agentPreferences":["fake/hidden"]}""", update["changed"].toString())
    }

    @Test
    fun namesWhatItChangesToAServerThatTakesIt() = runTest {
        val limited = Json.parseToJsonElement("""{"fake":{"env":[{"name":"KEY","secret":true}]}}""")
        val fake =
            connected(
                FakeMachine.settings(
                    "agentPreferences" to limited,
                    "onlyModels" to Json.parseToJsonElement("""{"fake":["a","b"]}"""),
                ),
                listOf(CHANGED_SETTINGS),
            )
        fun changed() = fake.params("settings.update").last()["changed"].toString()
        tag("agent-on").performClick()
        settle()
        assertEquals("""{"agentPreferences":["fake/off"]}""", changed())
        tag("agent-show-b").performScrollTo().performClick()
        settle()
        assertEquals("""{"agentPreferences":["fake/hidden"],"onlyModels":["fake"]}""", changed())
    }

    @Test
    fun anAddedIdNowListedCanBeRemovedButNotRenamed() = runTest {
        val saved = Json.parseToJsonElement("""{"fake":{"added":[{"id":"b"}],"hidden":["c"]}}""")
        val fake = connected(FakeMachine.settings("agentPreferences" to saved))
        tag("agent-model-b").performScrollTo()
        compose.onNodeWithText("Name b").performClick()
        settle()
        tag("add-model-name").assertDoesNotExist()
        tag("added-save").assertDoesNotExist()
        tag("added-remove").performClick()
        settle()
        assertEquals("""{"fake":{"hidden":["c"]}}""", fake.preferences().toString())
    }

    @Test
    fun whatThisVersionDoesNotKnowIsSentBackAsItCame() = runTest {
        val later =
            Json.parseToJsonElement(
                    """{"fake":{"later":{"deep":[1,null]},"added":[{"id":"x","name":"Old","tint":"red"}]},
                    "other":{"later":true},"third":{}}"""
                )
                .jsonObject
        val fake = connected(FakeMachine.settings("agentPreferences" to later))
        tag("agent-on").performClick()
        settle()
        tag("agent-on").performClick()
        settle()
        assertEquals(JsonObject(later - "third"), fake.preferences())
        tag("agent-model-x").performScrollTo()
        compose.onNodeWithText("Old").performClick()
        settle()
        tag("add-model-name").performTextReplacement("New")
        fake.failNext("settings.update", "failed", "Try again")
        tag("added-save").performClick()
        settle()
        tag("add-model-name").assertTextContains("New")
        tag("added-save").performClick()
        settle()
        assertEquals(
            Json.parseToJsonElement("""[{"id":"x","name":"New","tint":"red"}]"""),
            fake.preferences().getValue("fake").jsonObject.getValue("added"),
        )
    }

    @Test
    fun anOlderServerShowsOnlyTheModels() = runTest {
        val fake = connected(FakeMachine.settings())
        tag("agent-older").assertExists()
        tag("agent-on").assertDoesNotExist()
        tag("agent-show-a").assertDoesNotExist()
        tag("agent-model-c").performScrollTo().assertExists()
        assertTrue(fake.params("settings.update").isEmpty())
    }

    private val none = "agentPreferences" to buildJsonObject {}

    private fun details(text: String) = "agentDetails" to Json.parseToJsonElement(text)

    private fun FakeMachine.looks() =
        params("settings.update").map { it.getValue("agentDetails").toString() }

    private suspend fun TestScope.named(details: String = "{}") =
        connected(FakeMachine.settings(none, details(details))) {
            agents = catalogue(capable("fake", "models"), agentEntry("other"))
        }

    private fun TestScope.type(name: String) {
        tag("agent-name").performTextReplacement(name)
        tag("agent-name").performImeAction()
        settle()
    }

    @Test
    fun aNameIsSavedWhenItIsDoneAndAnEmptyOneIsTheUsualNameAgain() = runTest {
        val fake = named()
        tag("agent-usual-name").assertDoesNotExist()
        compose.onAllNodesWithText("Agent fake", useUnmergedTree = true).assertCountEquals(2)
        type("  Night shift ")
        val sent = fake.params("settings.update").single()
        assertEquals("""{"fake":{"name":"Night shift"}}""", sent["agentDetails"].toString())
        assertEquals("""{"agentDetails":["fake"]}""", sent["changed"].toString())
        assertFalse("agentPreferences" in sent)
        assertFalse("scope" in sent)
        tag("agent-usual-name").assertTextEquals("Agent fake")
        tag("agent-name").assertTextContains("Night shift")
        val sessions = shell.machines.value!!.single().sessions!!
        assertEquals("Night shift", sessions.agents.name("fake"))
        type("Agent fake")
        assertEquals("{}", fake.looks().last())
        tag("agent-usual-name").assertDoesNotExist()
        type("Night shift")
        type("")
        assertEquals("{}", fake.looks().last())
        assertEquals(4, fake.looks().size)
        type("")
        assertEquals(4, fake.looks().size)
    }

    @Test
    fun aNameThatCannotBeSavedStaysAsTypedWithTheReason() = runTest {
        val fake = named("""{"fake":{"name":"Night shift"}}""")
        for ((name, reason) in
            listOf(
                "x".repeat(41) to "Use a name of 40 characters at most.",
                "a\u0007b" to "Use a name without line breaks, tabs and other control characters.",
                "agent OTHER" to "Another agent already has this name.",
            )) {
            type(name)
            compose.onNodeWithText(reason).assertExists()
            tag("agent-name").assertTextContains(name)
        }
        tag("agent-name").performKeyInput { pressKey(androidx.compose.ui.input.key.Key.Escape) }
        settle()
        tag("agent-name").assertTextContains("Night shift")
        compose.onNodeWithText("Another agent already has this name.").assertDoesNotExist()
        assertTrue(fake.looks().isEmpty())
        type("\uD83D\uDE42".repeat(40))
        assertEquals(1, fake.looks().size)
    }

    @Test
    fun aNameIsSavedWhenThePersonLeavesThePageAndAFailureShowsWhatIsSaved() = runTest {
        val fake = named()
        tag("agent-name").performTextInput("Lamp")
        tag("back").performClick()
        settle()
        assertEquals(listOf("""{"fake":{"name":"Lamp"}}"""), fake.looks())
        tag("agent-fake").performClick()
        settle()
        fake.failNext("settings.update", "failed", "No room")
        type("Lantern")
        compose.onNodeWithText("No room").assertExists()
        tag("agent-name").assertTextContains("Lamp")
    }

    @Test
    fun aColourIsChosenInItsSheetOrTypedAndTakenAway() = runTest {
        val fake = named("""{"fake":{"name":"Lamp"}}""")
        fun open() {
            tag("agent-colour").performClick()
            settle()
        }
        open()
        val swatches =
            io.github.wilsonwan.whaleshark.protocol.agentColours.map {
                tag("agent-colour-${it.value}").assertContentDescriptionEquals(it.name)
            }
        for (swatch in swatches) swatch
            .assertIsNotSelected()
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
        assertEquals(
            listOf(6, 6),
            swatches.groupBy { it.getBoundsInRoot().top }.values.map { it.size },
        )
        tag("agent-colour-usual").assertIsNotEnabled()
        tag("agent-colour-#2e9457").performClick()
        settle()
        assertEquals("""{"fake":{"name":"Lamp","colour":"#2e9457"}}""", fake.looks().last())
        tag("agent-colour").assert(hasText("Green"))
        open()
        tag("agent-colour-#2e9457").assertIsSelected()
        tag("agent-colour-other").performTextInput("12345")
        tag("agent-colour-use").performClick()
        settle()
        compose.onNodeWithText("Type six digits", substring = true).assertExists()
        assertEquals(1, fake.looks().size)
        tag("agent-colour-other").performTextReplacement("12ABef")
        tag("agent-colour-use").performClick()
        settle()
        assertEquals("""{"fake":{"name":"Lamp","colour":"#12abef"}}""", fake.looks().last())
        tag("agent-colour").assert(hasText("#12abef"))
        open()
        tag("agent-colour-other").assertTextContains("#12abef")
        tag("agent-colour-usual").performClick()
        settle()
        assertEquals("""{"fake":{"name":"Lamp"}}""", fake.looks().last())
    }

    @Test
    fun aNameAndAColourChosenRightAfterItAreBothKept() = runTest {
        val fake = named()
        val held = fake.hold("settings.update")
        type("Lamp")
        tag("agent-colour").performClick()
        settle()
        tag("agent-colour-#d14343").performClick()
        settle()
        assertEquals("""{"fake":{"name":"Lamp","colour":"#d14343"}}""", fake.looks().last())
        held.complete(Unit)
        settle()
        tag("agent-name").assertTextContains("Lamp")
        tag("agent-colour").assert(hasText("Red"))
    }

    @Test
    fun anAgentIsRemovedAfterAQuestionAndComesBackAsItWas() = runTest {
        val fake =
            connected(
                FakeMachine.settings(
                    "agentPreferences" to Json.parseToJsonElement("""{"fake":{"hidden":["b"]}}"""),
                    details("""{"fake":{"name":"Lamp","colour":"#2e9457"}}"""),
                ),
                listOf(CHANGED_SETTINGS),
            )
        tag("agent-remove").performClick()
        settle()
        compose
            .onNodeWithText("The program, its sign-in, your settings for it and", substring = true)
            .assertExists()
        assertTrue(fake.params("settings.update").isEmpty())
        tag("confirm").performClick()
        settle()
        assertEquals(
            Json.parseToJsonElement(
                """{"agentPreferences":{"fake":{"off":true,"hidden":["b"]}},
                "agentDetails":{"fake":{"name":"Lamp","colour":"#2e9457","removed":true}},
                "changed":{"agentPreferences":["fake/off"],"agentDetails":["fake"]}}"""
            ),
            fake.params("settings.update").single(),
        )
        tag("agent-page").assertDoesNotExist()
        compose.onNodeWithText("Removed").assertExists()
        tag("agent-fake").performClick()
        settle()
        tag("agent-removed").assertExists()
        tag("agent-on").assertDoesNotExist()
        tag("agent-remove").assertDoesNotExist()
        tag("agent-name").assertTextContains("Lamp")
        tag("agent-add-back").performClick()
        settle()
        val back = fake.params("settings.update").last()
        assertEquals("""{"fake":{"hidden":["b"]}}""", back["agentPreferences"].toString())
        assertEquals(
            """{"fake":{"name":"Lamp","colour":"#2e9457"}}""",
            back["agentDetails"].toString(),
        )
        tag("agent-on").assertIsOn()
        tag("agent-remove").assertExists()
    }

    @Test
    fun theAgentOfNewSessionsCannotBeRemoved() = runTest {
        val start =
            Json.parseToJsonElement(
                """{"agent":"fake","model":"a","thinkingLevel":null,"fast":false}"""
            )
        connected(FakeMachine.settings(none, details("{}"), "newSessionAgent" to start))
        tag("agent-remove").assertIsNotEnabled()
        compose
            .onNodeWithText("New sessions start with it. Choose another in Sessions first.")
            .assertExists()
    }

    @Test
    fun aServerWithoutNamesAndColoursIsSentNone() = runTest {
        val fake = connected(FakeMachine.settings(none))
        tag("agent-on").assertExists()
        tag("agent-look").assertDoesNotExist()
        tag("agent-remove").assertDoesNotExist()
        tag("agent-on").performClick()
        settle()
        assertEquals(setOf("agentPreferences"), fake.params("settings.update").single().keys)
    }

    @Test
    fun turningARemovedAgentOnOrOffElsewhereMakesItNoRemovedOneAgain() = runTest {
        val fake = connected(FakeMachine.settings(none, details("""{"fake":{"removed":true}}""")))
        tag("agent-on").assertIsOn().performClick()
        settle()
        val sent = fake.params("settings.update").single()
        assertEquals("""{"fake":{"off":true}}""", sent["agentPreferences"].toString())
        assertEquals("{}", sent["agentDetails"].toString())
        tag("agent-on").assertIsOff()
        tag("agent-removed").assertDoesNotExist()
    }

    private fun FakeMachine.refreshes() =
        params("agents.models").map { it["refresh"]?.jsonPrimitive?.content }

    @Test
    fun removingTheOnlyAdditionHidesItInBothPickersBeforeRefresh() = runTest {
        val saved = Json.parseToJsonElement("""{"fake":{"added":[{"id":"extra","name":"New"}]}}""")
        val fake = connected(FakeMachine.settings("agentPreferences" to saved))
        val listed = Array(ProtocolLimits.MAX_MODELS - 1) { model("m$it") }
        fake.models["fake"] = listing(*listed, model("extra").changed { put("added", true) })
        tag("agent-page-check").performClick()
        settle()
        val sessions = shell.machines.value!!.single().sessions!!
        val connection = checkNotNull(sessions.connection)
        val store = sessions.agentPreferences
        fun picker(preferences: Map<String, AgentPreference>?) =
            AgentChoices(
                sessions.models,
                connection,
                sessions.agents.agent(connection, "fake"),
                "fake",
                ModelChoice(),
                mode = null,
                busy = false,
                modeBusy = false,
                failure = null,
                chooseModel = {},
                chooseMode = {},
                preferences = preferences,
            )
        compose.runOnIdle {
            assertEquals("New", picker(store.current).models.last().name)
            store.change("fake") { it.removed("extra") }
            assertTrue(checkNotNull(store.current).isEmpty())
            assertEquals("extra", picker(null).models.last().id)
            val choices = picker(store.current)
            assertEquals(listed.size, choices.models.size)
            assertEquals(choices.models, choices.modelsOf("fake"))
            assertFalse(choices.models.any { it.id == "extra" })
        }
        settle()
    }

    @Test
    fun checkAgainReadsTheModelsNowAndKeepsTheOnesShown() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        assertEquals("recent", fake.refreshes().last())
        fake.models["fake"] = listing(model("a", default = true), model("new"))
        val held = fake.hold("agents.models")
        tag("agent-page-check").performClick()
        settle()
        assertEquals("now", fake.refreshes().last())
        tag("agent-models-loading").assertDoesNotExist()
        compose.onNodeWithText("3 models, 3 shown, 0 favourites").assertExists()
        held.complete(Unit)
        settle()
        compose.onNodeWithText("2 models, 2 shown, 0 favourites").assertExists()
        fake.failNext("agents.models", "timed_out", "no")
        tag("agent-page-check").performClick()
        settle()
        tag("agent-models-outdated").assertExists()
        compose.onNodeWithText("2 models, 2 shown, 0 favourites").assertExists()
    }

    @Test
    fun onlyOneCheckAgainShows() = runTest {
        val fake = connected(FakeMachine.settings("agentPreferences" to buildJsonObject {}))
        fake.agents = catalogue(agentEntry("fake", state = "unknown"))
        tag("agent-page-check").performClick()
        settle()
        tag("agent-check-fake").assertExists()
        tag("agent-page-check").assertDoesNotExist()
    }
}
