package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AgentSheetTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun tap(value: String) = tag(value).performClick()

    private fun star(name: String) = compose.onNodeWithContentDescription("Star $name")

    private fun favorite(agent: String, model: String, name: String = "Name $model") =
        buildJsonObject {
            put("agent", agent)
            put("model", model)
            put("name", name)
        }

    private fun FakeMachine.twoAgents() {
        agents = catalogue(capable("fake", "models"), capable("other", "models"))
        models["fake"] = fullList
        models["other"] = listing(model("o"))
    }

    @Test
    fun turningOffTheSessionAgentKeepsTheMessageAndOffersOnlyTheOtherAgent() = runTest {
        val fake =
            open(0) {
                twoAgents()
                features = features + FOLDER_AGENTS
                change(conversation())
                drop()
                connect()
            }
        tap("message")
        tag("message").performTextInput("Keep this")
        val saved = buildJsonObject { putJsonObject("fake") { put("off", true) } }
        fake.change(FakeMachine.settings("agentPreferences" to saved))
        settle()
        tag("send").assertIsEnabled()
        tag("model").assertIsEnabled()
        tag("model").assert(hasStateDescription("Agent fake, Name a, Think high"))
        fake.change(
            FakeMachine.project().sessionData {
                putJsonObject("agentOverrides") { put("fake", false) }
            }
        )
        settle()
        tag("message").assertTextContains("Keep this")
        tag("send").assertIsNotEnabled()
        tap("switch-folder-agent")
        settle()
        tag("agent-fake").assertDoesNotExist()
        tag("agent-other").assertIsSelected()
        tap("model-id-o")
        tag("switch-agent").assertIsEnabled()
        assertTrue(fake.params("sessions.switchAgent").isEmpty())
    }

    @Test
    fun removedCommandKeepsItsNameInThePicker() = runTest {
        open(0) {
            agents = buildJsonObject {
                putJsonArray("agents") {}
                putJsonObject("removed") { put("fake", "Orchid") }
            }
        }
        tap("message")
        tag("model").assert(hasStateDescription("Orchid (removed)"))
    }

    @Test
    fun starsComeFromTheServerAndAFullListPutsTheStarBack() = runTest {
        val fake =
            open(0) {
                twoAgents()
                favorites(favorite("other", "o"), favorite("fake", "c", "Old name"))
                change(conversation())
                drop()
                connect()
            }
        tap("message")
        tap("model")
        tap("all-models")
        tag("agent-fake").assertIsSelected()
        star("Name a").assertIsOff().performClick()
        settle()
        assertEquals(
            addFavorite(FavoriteModel("fake", "a", "Name a")).params,
            fake.params("favorites.add").single(),
        )
        star("Name a").assertIsOn()
        tap("agent-starred")
        settle()
        tag("starred-other-o").assertExists()
        tag("starred-fake-a").assertIsSelected()
        star("Name c").assertIsOn()
        star("Name o").performClick()
        settle()
        assertEquals(removeFavorite("other", "o").params, fake.params("favorites.remove").single())
        tag("starred-other-o").assertDoesNotExist()
        tap("starred-fake-a")
        settle()
        tap("model")
        tag("short-fake-a").assertIsSelected()
        assertTrue(fake.params("sessions.setModel").isEmpty())
        tag("model")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Agent fake, Name a, Think high",
                )
            )
        tap("all-models")
        fake.favoriteLimit = 1
        star("Name b").performClick()
        settle()
        compose
            .onNodeWithText("The star list is full. Take a star away to add this model.")
            .assertExists()
        star("Name b").assertIsOff()
    }

    @Test
    fun aServerWithoutStarsShowsNeitherStarsNorTheShelf() = runTest {
        open(0) {
            twoAgents()
            change(conversation())
        }
        tap("message")
        tap("model")
        tap("all-models")
        tag("model-id-a").assertExists()
        tag("agent-starred").assertDoesNotExist()
        star("Name a").assertDoesNotExist()
    }

    @Test
    fun anotherAgentOffersASwitchOnlyWhenTheSessionCanSwitch() = runTest {
        val fake =
            open(0) {
                twoAgents()
                agents =
                    catalogue(
                        capable("fake", "models"),
                        capable("other", "models"),
                        agentEntry("strict", modes = listOf("full-access")),
                    )
                change(conversation(state = "working"))
            }
        tap("message")
        tap("model")
        tap("all-models")
        tap("agent-other")
        settle()
        tag("agent-other").assertIsSelected()
        tag("model").assert(hasStateDescription("Agent fake, Name a, Think high"))
        tap("model-id-o")
        text("Continue with Agent other?").assertExists()
        tag("model-id-o").assertDoesNotExist()
        compose
            .onNodeWithText("Wait for the agent to finish, or stop it, before switching.")
            .assertExists()
        tag("switch-agent").assertIsNotEnabled()
        tap("stay-with-agent")
        tap("agent-strict")
        tap("model-default")
        compose
            .onNodeWithText(
                "Agent strict does not offer “Ask for everything”. Change the permissions first."
            )
            .assertExists()
        fake.change(conversation())
        settle()
        tag("switch-agent").assertIsNotEnabled()
        tap("stay-with-agent")
        tap("agent-other")
        tap("model-id-o")
        tag("switch-agent").assertIsEnabled()
        fake.failNext("sessions.switchAgent", "unknown_method", "ignored")
        tap("switch-agent")
        settle()
        compose
            .onAllNodesWithText("The server on test is too old to switch agents.")
            .onFirst()
            .assertExists()
        tap("switch-agent")
        settle()
        assertEquals(
            listOf(switchAgent("s", "other").params, switchAgent("s", "other").params),
            fake.params("sessions.switchAgent"),
        )
        tag("switch-page").assertDoesNotExist()
        assertEquals(setModel("s", "o", null).params, fake.params("sessions.setModel").single())
        tap("model")
        tag("short-other-o").assertIsSelected()
    }

    @Test
    fun permissionsOpenInTheSheetAndBackReturns() = runTest {
        open(0) {
            twoAgents()
            change(conversation())
        }
        tap("message")
        tap("model")
        tap("all-models")
        tap("all-models-back")
        tag("sheet-mode").assertTextEquals("Permissions", "Ask for everything").performClick()
        tag("sheet-mode-full-access").assertExists()
        tag("all-models").assertDoesNotExist()
        tap("permissions-back")
        tag("sheet-mode-full-access").assertDoesNotExist()
        tag("all-models").assertExists()
    }

    @Test
    fun ultracodeIsOfferedOnlyByClaudeCodeAndSentWithTheModel() = runTest {
        val fake =
            open(0) {
                agents = catalogue(capable("claudecode", "models"), capable("fake", "models"))
                models["claudecode"] = fullList
                models["fake"] = fullList
                change(conversation("claudecode"))
            }
        tap("message")
        tap("model")
        tap("all-models")
        tap("all-models-back")
        tag("ultracode").assertIsOff().performClick()
        settle()
        assertEquals(
            setModel("s", "a", "high", ultracode = true).params,
            fake.params("sessions.setModel").single(),
        )
        tag("ultracode").assertIsOn()
        tag("model")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Agent claudecode, Name a, Think high, Ultracode",
                )
            )
        fake.change(conversation())
        settle()
        tag("ultracode").assertDoesNotExist()
    }

    @Test
    fun aSwitchReadsAsOneLine() {
        val switched =
            ItemContent.AgentSwitch(SwitchedAgent("a", "Alpha"), SwitchedAgent("b", "Beta"), 3)
        assertEquals(
            "Switched from Alpha to Beta, 3 earlier entries left out of the handover",
            switched.words(),
        )
        val same =
            ItemContent.AgentSwitch(SwitchedAgent("a", "Same"), SwitchedAgent("b", "Same"), 0)
        assertEquals("Switched from Same (a) to Same (b)", same.words())
        assertEquals("Started the agent anew", same.copy(to = same.from).words())
    }

    @Test
    fun anOpenPickerShowsTheNewModelsAndKeepsItsSearchWhenASignInEnds() = runTest {
        val fake =
            open(0) {
                twoAgents()
                change(conversation())
                drop()
                connect()
            }
        settle()
        tap("message")
        tap("model")
        settle()
        assertEquals(
            "recent",
            fake.params("agents.models").last()["refresh"]?.jsonPrimitive?.content,
        )
        tap("all-models")
        settle()
        tag("model-id-a").assertIsSelected()
        for (setupsFollow in listOf(false, true)) {
            if (setupsFollow) compose.runOnIdle { sessions.setups.open() }
            settle()
            val id = "new$setupsFollow"
            val agents = fake.hold("agents.list")
            val models = fake.hold("agents.models")
            fake.models["fake"] = listing(model("a", default = true), model(id))
            fake.setupChange(
                setupRun(if (setupsFollow) 2 else 1, state = "succeeded", agent = "fake")
            )
            settle()
            tag("model-id-a").assertIsSelected()
            tag("model-id-$id").assertDoesNotExist()
            models.complete(Unit)
            agents.complete(Unit)
            settle()
            tag("model-id-a").assertIsSelected()
            tag("model-id-$id").assertExists()
        }
        tag("model-search").performTextInput("late")
        fake.models["fake"] = listing(model("a", default = true), model("late"))
        fake.setupChange(setupRun(3, state = "succeeded", agent = "fake"))
        settle()
        tag("model-search").assertTextContains("late")
        text("Name late").assertExists()
    }
}
