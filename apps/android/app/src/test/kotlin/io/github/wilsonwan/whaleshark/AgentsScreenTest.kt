package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class AgentsScreenTest : ShellFixture() {
    private val states =
        listOf("ready", "missing", "outdated", "signed-out", "unknown", "future", "ready")

    private fun agents(count: Int) = buildJsonObject {
        putJsonArray("agents") {
            repeat(count) { index ->
                addJsonObject {
                    put("id", "a$index")
                    put(
                        "name",
                        when (index) {
                            0 -> " \u200B"
                            1 -> "Test\nname"
                            else -> "Agent $index"
                        },
                    )
                    put("state", states[index % states.size])
                    put("version", if (index == 1) "v\t1" else null)
                    put("message", if (index == 2) "Please\u0000update" else null)
                }
            }
        }
    }

    @Test
    fun statesFollowTheWireAndTheListScrollsToTheLastAgent() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        fake.agents = agents(64)
        val gate = fake.hold("agents.list")
        openSettings("agents")
        awaitTag("agents-loading")
        testScheduler.runCurrent()
        tag("agent-fake").assertDoesNotExist()
        val owner = shell.machines.value!!.single().sessions!!
        owner.newSession.open(null)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.list").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        val labels = listOf("Ready", "Not installed", "Needs an update", "Signed out", "Unknown")
        val colors =
            listOf(
                ColorTokens.statusDone,
                ColorTokens.textMuted,
                ColorTokens.statusApprBadgeFg,
                ColorTokens.textMuted,
                ColorTokens.textMuted,
            )
        assertEquals(labels.zip(colors, ::Status), AgentState.entries.map { it.status() })
        tag("agent-a0").assertContentDescriptionEquals("a0, Ready")
        tag("agent-a1").assertContentDescriptionEquals("Test name, Not installed, v 1")
        for (index in 2..4) tag("agent-a$index")
            .assertContentDescriptionEquals("Agent $index, ${labels[index]}")
        tag("agent-a5").assertContentDescriptionEquals("Agent 5, Unknown")
        tag("agent-a6").assertContentDescriptionEquals("Agent 6, Ready")
        compose.onNodeWithText("Please update").assertExists()
        assertControls()
        tag("agent-list").performScrollToIndex(63)
        tag("agent-a63").assertIsDisplayed()
    }

    @Test
    fun aRemovedAgentStandsAtTheEndWithoutItsStateUntilItIsAddedBack() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        fake.agents = agents(3)
        val away = """{"a0":{"off":true,"startWith":"m"}}"""
        fake.change(
            FakeMachine.settings(
                "agentPreferences" to Json.parseToJsonElement(away),
                "agentDetails" to Json.parseToJsonElement("""{"a0":{"removed":true}}"""),
            )
        )
        openSettings("agents")
        flush()
        loaded("agent-add-back-a0")
        compose.onNodeWithText("Turned off").assertDoesNotExist()
        compose.onNodeWithText("Ready", useUnmergedTree = true).assertDoesNotExist()
        fun top(name: String) = tag(name).getBoundsInRoot().top
        assertTrue(top("agent-a2") < top("agent-a0"))
        tap("agent-add-back-a0")
        flush()
        val sent = fake.params("settings.update").single()
        assertEquals("""{"a0":{"startWith":"m"}}""", sent["agentPreferences"].toString())
        assertEquals("{}", sent["agentDetails"].toString())
        assertEquals("""["a0"]""", sent["changed"]!!.jsonObject["agentDetails"].toString())
        compose.onNodeWithText("Removed").assertDoesNotExist()
        assertTrue(top("agent-a0") < top("agent-a2"))
        assertControls()
    }

    @Test
    fun reopeningKeepsTheListWhileReadingItAgain() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        openSettings("agents")
        flush()
        loaded("agent-fake")
        tap("back")
        awaitTag("home")
        fake.agents = agents(1)
        val gate = fake.hold("agents.list")
        openSettings("agents")
        flush()
        tag("agent-fake").assertExists()
        tag("agents-loading").assertDoesNotExist()
        gate.complete(Unit)
        flush()
        loaded("agent-a0")
        tag("agent-fake").assertDoesNotExist()
    }

    @Test
    fun refreshKeepsTheListUntilFailureAndReconnectDropsTheOldList() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        openSettings("agents")
        awaitTag("agents")
        testScheduler.runCurrent()
        tag("agent-fake").assertExists()
        fake.failNext("agents.list", "later", "Bad\ncheck")
        tap("agents-refresh")
        tag("agent-fake").assertExists()
        tag("agents-loading").assertDoesNotExist()
        testScheduler.runCurrent()
        tag("agent-fake").assertDoesNotExist()
        compose.onNodeWithText("Bad check").assertExists()
        fake.agents = agents(0)
        tap("agents-retry")
        testScheduler.runCurrent()
        compose.onNodeWithText("No agents.").assertExists()
        fake.agents = agents(2)
        val gate = fake.hold("agents.list")
        tap("agents-refresh")
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        compose.onNodeWithText("Connect to office to see its agents.").assertExists()
        fake.agents = agents(1)
        fake.connect()
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        tag("agent-a0").assertExists()
        tag("agent-a1").assertDoesNotExist()
        tap("back")
        tag("home").assertExists()
    }

    @Test
    @Config(qualifiers = "w340dp-h240dp")
    fun aLongAgentErrorLeavesRoomToRetry() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        fake.failNext("agents.list", "later", "W".repeat(300))
        openSettings("agents")
        awaitTag("agents")
        testScheduler.runCurrent()
        compose.onNodeWithText("W".repeat(300)).assertExists()
        tag("agents-retry").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        tag("agents-retry").assertIsDisplayed().performClick()
        testScheduler.runCurrent()
        tag("agent-fake").assertExists()
    }

    @Test
    fun agentNamesRevealDirectionalCharactersInTextAndSpeech() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        fake.agents = buildJsonObject {
            putJsonArray("agents") {
                addJsonObject {
                    put("id", "renamed")
                    put("name", "Ab\u202Ecd")
                    put("state", "ready")
                    put("version", JsonNull)
                    put("message", JsonNull)
                }
            }
        }
        openSettings("agents")
        awaitTag("agents")
        testScheduler.runCurrent()
        tag("agent-renamed").assertContentDescriptionEquals("Ab⟨U+202E⟩cd, Ready")
        compose.onNodeWithText("Ab⟨U+202E⟩cd", useUnmergedTree = true).assertExists()
    }
}
