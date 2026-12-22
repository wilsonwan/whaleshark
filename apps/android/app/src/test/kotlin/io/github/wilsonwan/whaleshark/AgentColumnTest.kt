package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.switchAgent
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private const val COPY = "It gets a written copy of this conversation."

class AgentColumnTest : ConversationFixture() {
    private val names =
        mapOf(
            "claudecode" to ("Claude Code" to "Claude"),
            "codex" to ("Codex" to "Codex"),
            "opencode" to ("OpenCode" to "OpenCode"),
            "pi" to ("Pi" to "Pi"),
            "copilot" to ("GitHub Copilot" to "Copilot"),
            "grok" to ("Grok Build" to "Grok"),
            "antigravity" to ("Antigravity" to "Antigravity"),
        )
    private val problems = mapOf("copilot" to "Not signed in", "grok" to "Not installed")
    private val items = listOf("starred") + names.keys

    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun item(id: String) = tag("agent-$id")

    private fun bounds(value: String) = tag(value).getUnclippedBoundsInRoot()

    private val columnScroll
        get() =
            tag("agents")
                .fetchSemanticsNode()
                .config[SemanticsProperties.VerticalScrollAxisRange]
                .maxValue()

    private suspend fun TestScope.allModels(
        agent: String = "claudecode",
        mode: String = "ask",
        offers: Map<String, List<String>> = emptyMap(),
    ): FakeMachine {
        val fake =
            open(0) {
                agents =
                    catalogue(
                        *names
                            .map { (id, name) ->
                                agentEntry(
                                        id,
                                        if (id in problems) "missing" else "ready",
                                        problems[id],
                                        offers[id] ?: listOf("ask"),
                                        name.first,
                                    )
                                    .changed {
                                        putJsonObject("capabilities") { put("models", true) }
                                    }
                            }
                            .toTypedArray()
                    )
                for (id in names.keys - problems.keys) models[id] =
                    listing(model("$id-model", default = true))
                favorites()
                change(conversation(agent).sessionData { put("mode", mode) })
                drop()
                connect()
            }
        settle()
        tag("message").performClick()
        tag("model").performClick()
        tag("all-models").performClick()
        settle()
        return fake
    }

    private fun assertInView(id: String) {
        val column = bounds("agents")
        val item = item(id).assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue("$id $item in $column", item.top >= column.top && item.bottom <= column.bottom)
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun everyAgentShowsWithoutScrolling() = runTest {
        allModels()
        assertEquals(0f, columnScroll)
        for (id in items) assertInView(id)
        val tops = items.map { bounds("agent-$it").top }
        assertEquals(tops.sorted(), tops)
        item("starred").assertTextEquals("Starred")
        for ((id, name) in names) item(id)
            .assertContentDescriptionEquals(name.first)
            .assertTextEquals(name.second)
        assertTrue(bounds("agents").right <= bounds("model-id-claudecode-model").left)
    }

    @Test
    @Config(qualifiers = "w411dp-h480dp")
    fun aLowWindowScrollsTheColumnToTheAgentInUse() = runTest {
        allModels("antigravity")
        assertTrue(columnScroll > 0)
        item("antigravity").assertIsSelected()
        assertInView("antigravity")
        item("starred").assertIsNotDisplayed().performScrollTo().performClick()
        settle()
        assertInView("starred")
        tag("starred-models").assertExists()
    }

    @Test
    @Config(qualifiers = "w411dp-h700dp")
    fun largeTextKeepsTheLogosAndTheirLabels() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        allModels("antigravity")
        assertTrue(columnScroll > 0)
        assertInView("antigravity")
        for ((id, name) in names) {
            item(id)
                .performScrollTo()
                .assertContentDescriptionEquals(name.first)
                .assertHeightIsAtLeast(48.dp)
                .assertWidthIsAtLeast(48.dp)
            compose
                .onNode(
                    hasTestTag("agent-icon-$id") and hasAnyAncestor(hasTestTag("agents")),
                    useUnmergedTree = true,
                )
                .assertIsDisplayed()
        }
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun slightlyLargerTextKeepsTheNames() = runTest {
        RuntimeEnvironment.setFontScale(1.15f)
        compose.activityRule.scenario.recreate()
        allModels()
        for ((id, name) in names) item(id).assertTextEquals(name.second)
    }

    @Test
    @Config(qualifiers = "ar-ldrtl-w411dp-h960dp")
    fun rightToLeftTheColumnIsOnTheRight() = runTest {
        allModels()
        assertTrue(bounds("agents").left >= bounds("model-id-claudecode-model").right)
        assertEquals(411f, bounds("agents").right.value, 1f)
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun choosingAnAgentChangesOnlyTheList() = runTest {
        val fake = allModels()
        val top = bounds("all-models-back").top
        for (id in listOf("codex", "copilot", "starred", "opencode")) {
            item(id).performClick().assertIsSelected()
            settle()
            assertEquals(top, bounds("all-models-back").top)
        }
        item("claudecode").assertIsNotSelected()
        tag("model-id-opencode-model").assertIsNotSelected()
        for (call in listOf("sessions.setModel", "sessions.switchAgent", "settings.update")) {
            assertTrue(call, fake.params(call).isEmpty())
        }
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun anAgentThatIsNotReadyShowsItsReasonBesideTheColumn() = runTest {
        allModels()
        for ((id, problem) in problems) {
            item(id)
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, problem))
                .performClick()
            settle()
            val reason = compose.onNodeWithText("${names.getValue(id).first}\n$problem")
            reason.assertIsDisplayed()
            assertTrue(reason.getUnclippedBoundsInRoot().left >= bounds("agents").right)
        }
        assertFalse(SemanticsProperties.StateDescription in item("pi").fetchSemanticsNode().config)
    }

    private suspend fun TestScope.askAbout(id: String) {
        item(id).performClick()
        settle()
        tag("model-id-$id-model").performClick()
        settle()
    }

    private fun words() =
        compose
            .onAllNodes(hasAnyAncestor(hasTestTag("switch-page")))
            .fetchSemanticsNodes()
            .flatMap { it.config.getOrElse(SemanticsProperties.Text) { emptyList() } }
            .map { it.text }

    private fun assertCentred(node: SemanticsNodeInteraction) {
        val place = node.getUnclippedBoundsInRoot()
        assertEquals(411f / 2, (place.left + place.right).value / 2, 1f)
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun theQuestionNamesThePermissionsOnlyWhenTheyChange() = runTest {
        val modes = mapOf("codex" to listOf("ask", "accept-edits"), "opencode" to listOf("ask"))
        val fake = allModels(mode = "accept-edits", offers = modes)
        askAbout("codex")
        assertEquals(listOf("Continue with Codex?", COPY, "Cancel", "Switch"), words())
        tag("stay-with-agent").performClick()
        settle()
        askAbout("opencode")
        assertEquals(
            listOf(
                "Continue with OpenCode?",
                COPY,
                "Permissions change to “Ask for everything”.",
                "Cancel",
                "Switch",
            ),
            words(),
        )
        assertCentred(tag("switch-logos"))
        for (line in words().take(3)) assertCentred(compose.onNodeWithText(line))
        tag("switch-agent").assertIsEnabled().performClick()
        settle()
        assertEquals(
            switchAgent("s", "opencode").params,
            fake.params("sessions.switchAgent").single(),
        )
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun theQuestionSaysWhichPermissionsTheAgentDoesNotOffer() = runTest {
        allModels(mode = "accept-edits", offers = mapOf("codex" to listOf("full-access")))
        askAbout("codex")
        assertEquals(
            listOf(
                "Continue with Codex?",
                "Codex does not offer “Accept edits”. Change the permissions first.",
                "Cancel",
                "Switch",
            ),
            words(),
        )
        tag("switch-agent").assertIsNotEnabled()
    }
}
