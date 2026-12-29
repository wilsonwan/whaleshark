package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATES
import io.github.wilsonwan.whaleshark.protocol.CHANGED_SETTINGS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class AgentLookTest : ComputersFixture() {
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private fun computer(details: String?, preferences: String = "{}") =
        listOfNotNull(
                "agentPreferences" to json(preferences),
                details?.let { "agentDetails" to json(it) },
            )
            .let { listOf(FakeMachine.project(), FakeMachine.settings(*it.toTypedArray())) }

    private fun setUp(id: String, name: String, state: String = "ready") =
        setupAgents(state, unattended = true, id = id)
            .getValue("agents")
            .jsonArray
            .single()
            .jsonObject
            .changed {
                put("name", name)
                put("message", JsonNull)
            }

    private suspend fun TestScope.open(
        vararg computers: Pair<String, List<JsonObject>>,
        prepare: FakeMachine.() -> Unit = {},
    ): Map<String, FakeMachine> {
        val fakes =
            computers(*computers) {
                features += listOf(CHANGED_SETTINGS, AGENT_UPDATES)
                agents = catalogue(setUp("lamp", "Lamp"), setUp("forge", "Forge", "outdated"))
                prepare()
            }
        openSettings("agents")
        settle()
        return fakes
    }

    private fun FakeMachine.changes() = params("settings.update")

    private fun find(tag: String) =
        tag("agent-page-list").performScrollToNode(hasTestTag(tag)).let { tag(tag) }

    @Test
    fun oneNameGoesToEveryComputerThatKeepsItAndTheOlderOneIsNamed() = runTest {
        val fakes =
            open("den" to computer("{}"), "loft" to computer("{}"), "attic" to computer(null))
        press("agent-lamp")
        compose
            .onNodeWithText("attic shows the usual name until its server is updated.")
            .assertExists()
        find("agent-name").performTextInput("Night shift")
        tag("agent-name").performImeAction()
        settle()
        for (name in listOf("den", "loft")) assertEquals(
            json(
                """{"agentDetails":{"lamp":{"name":"Night shift"}},
                "changed":{"agentDetails":["lamp"]}}"""
            ),
            fakes.getValue(name).changes().single(),
        )
        assertTrue(fakes.getValue("attic").changes().isEmpty())
        tag("agent-usual-name").assertTextEquals("Lamp")
        press("back")
        compose.onNodeWithText("Night shift").assertExists()
        compose.onNodeWithText("Lamp").assertDoesNotExist()
    }

    @Test
    fun anAgentIsRemovedOnOneComputerAndThenOnAll() = runTest {
        val fakes = open("den" to computer("{}"), "loft" to computer("{}"))
        press("agent-lamp")
        tag("agent-page-list").performScrollToNode(hasText("Remove on den"))
        compose.onNodeWithText("Remove on den").performClick()
        settle()
        compose.onNodeWithText("all pickers on den", substring = true).assertExists()
        press("confirm")
        assertTrue(fakes.getValue("loft").changes().isEmpty())
        compose.onNodeWithText("Removed on den").assertExists()
        compose.onNodeWithText("Removed").assertDoesNotExist()
        press("agent-lamp")
        tag("agent-on").assertIsOn()
        compose.onNodeWithText("On for", substring = true).assertDoesNotExist()
        tag("agent-page-list").performScrollToNode(hasText("Remove on loft"))
        compose.onNodeWithText("Remove on loft").performClick()
        settle()
        press("confirm")
        compose
            .onNodeWithText("Removed")
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        tag("agent-list").performScrollToNode(hasTestTag("agent-add-back-lamp"))
        tag("agent-add-back-lamp").assertContentDescriptionEquals("Add back Lamp")
        press("agent-lamp")
        tag("agent-on").assertDoesNotExist()
        compose
            .onNodeWithText("You removed this agent on den and loft.", substring = true)
            .assertExists()
        press("back")
        press("agent-add-back-lamp")
        for (fake in fakes.values) assertEquals(
            json(
                """{"agentPreferences":{},"agentDetails":{},
                "changed":{"agentPreferences":["lamp/off"],"agentDetails":["lamp"]}}"""
            ),
            fake.changes().last(),
        )
        compose.onNodeWithText("Removed").assertDoesNotExist()
        compose.onNodeWithText("Ready on 2 computers").assertExists()
    }

    @Test
    fun aTurnedOffAgentSaysSoByComputerAndUpdateAllLeavesARemovedOneOut() = runTest {
        val removed = """{"forge":{"removed":true}}"""
        val fakes =
            open(
                "den" to computer(removed, """{"forge":{"off":true},"lamp":{"off":true}}"""),
                "loft" to computer("{}"),
            )
        compose.onNodeWithText("Turned off on den").assertExists()
        compose.onNodeWithText("Removed on den · Update on loft").assertExists()
        press("agents-update-all")
        assertTrue(fakes.getValue("den").params("agents.setupStart").isEmpty())
        assertEquals(1, fakes.getValue("loft").params("agents.setupStart").size)
    }

    @Test
    fun aNameGivenOnAnotherAppShowsWithoutARefresh() = runTest {
        val fake = open("den" to computer("{}")).getValue("den")
        val asked = fake.params("agents.list").size
        fake.change(
            FakeMachine.settings(
                "agentPreferences" to json("{}"),
                "agentDetails" to json("""{"lamp":{"name":"Night shift"}}"""),
            )
        )
        settle()
        assertEquals(asked + 1, fake.params("agents.list").size)
        tag("agent-lamp").assertContentDescriptionEquals("Night shift, Ready")
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-mdpi", fontScale = 2f)
    fun theLargestTextFitsASmallPhone() = runTest {
        val name = "The one that works on the garden at night"
        open("den" to computer("""{"lamp":{"name":"$name","colour":"#2e9457"}}"""))
        press("agent-lamp")
        for (row in listOf("agent-name", "agent-colour")) {
            val bounds = find(row).assertHeightIsAtLeast(48.dp).getBoundsInRoot()
            assertTrue(bounds.left >= 0.dp && bounds.right <= 320.dp)
        }
        press("agent-colour")
        for (swatch in listOf("#d14343", "#2a8fc4", "#6e7683")) tag("agent-colour-$swatch")
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
        tag("agent-colour-usual").performScrollTo().assertIsDisplayed()
        press("agent-colour-usual")
        press("back")
        tag("agent-list").performScrollToNode(hasTestTag("agent-forge"))
    }

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun picturesLight() = pictures("light")

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun picturesDark() = pictures("dark")

    @Test
    @Config(
        qualifiers = "w320dp-h900dp-notnight-xhdpi",
        fontScale = 2f,
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun picturesLargest() = pictures("largest")

    private fun pictures(theme: String) = runTest {
        fun capture(name: String, node: SemanticsNodeInteraction = compose.onRoot()) {
            val out = File("build/agent-look").apply { mkdirs() }
            out.resolve("$name-$theme.png").outputStream().use {
                node.captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        val details =
            """{"codex":{"name":"Night shift","colour":"#d4692a"},"grok":{"colour":"#7757dc"},
            "antigravity":{"colour":"#2e9457"},"opencode":{"removed":true}}"""
        open("den" to computer(details, """{"opencode":{"off":true},"copilot":{"off":true}}""")) {
            fun agent(id: String, name: String, state: String = "ready") =
                capable(id, "models").changed {
                    put("name", name)
                    put("state", state)
                    put("version", "2.4.0")
                }
            agents =
                catalogue(
                    agent("claudecode", "Claude Code"),
                    agent("codex", "Codex"),
                    agent("copilot", "GitHub Copilot"),
                    agent("grok", "Grok Build", "signed-out"),
                    agent("antigravity", "Antigravity"),
                    agent("opencode", "OpenCode"),
                )
            for (id in listOf("claudecode", "codex", "grok", "antigravity", "copilot")) models[id] =
                listing(model("$id-large", default = true), model("$id-small"))
        }
        tag("agents").assertExists()
        capture("list")
        press("agent-codex")
        capture("page")
        press("agent-colour")
        capture("colours", compose.onNode(isDialog()))
        dismissSheet("Colour")
        press("back")
        press("back")
        awaitTag("home")
        press("new-session")
        press("model")
        press("all-models")
        capture("picker", compose.onNode(isDialog()))
    }
}
