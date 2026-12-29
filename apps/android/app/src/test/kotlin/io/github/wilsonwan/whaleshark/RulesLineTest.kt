package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class RulesLineTest : ProjectChatFixture() {
    private val change = ScriptedMissions.id("change")

    private fun changed(
        added: String = "- Ask before a release.",
        removed: String = "",
        undone: Boolean = false,
        rev: Int = 2,
    ) = buildJsonObject {
        put("kind", "notice")
        put("id", "n2")
        put("seq", 2)
        put("rev", rev)
        put("time", now + 2000)
        put("text", "Words for an older app.")
        putJsonObject("rules") {
            put("change", change)
            put("added", added)
            put("removed", removed)
            put("undone", undone)
        }
    }

    private fun chat(line: JsonObject = changed()) =
        listOf(
            ask(1, "Add to the rules: ask before a release."),
            line,
            say(3, "The rules now say so."),
        )

    private suspend fun TestScope.openLine(
        line: JsonObject = changed(),
        able: Boolean = true,
        archivedAt: Long? = null,
        more: List<JsonObject> = emptyList(),
    ): FakeMachine {
        val fake =
            open(chat(line) + more) {
                shop(archivedAt)
                missions.rulesBefore[change] = "- Only this."
                if (able) features = features + "mission-rule-changes"
            }
        if (archivedAt == null) openChat()
        else go("place-MISSIONS", "projects-archived", "project-${id("shop")}")
        return fake
    }

    private fun words(text: String) =
        compose
            .onNode(
                hasText(text) and hasAnyAncestor(hasTestTag("rules-changed")),
                useUnmergedTree = true,
            )
            .assertExists()

    private fun FakeMachine.undoes() = calls.filter { it.method == "missions.undoRules" }

    private val rulesChosen = SemanticsMatcher.expectValue(SemanticsProperties.Selected, true)

    @Test
    fun theWordsOpenWhatChanged() = runTest {
        openLine(changed("- Times in **minutes**.\n- Ask \u202Efirst.", "- Times in hours."))
        words("Rules changed")
        compose.onNodeWithText("Words for an older app.").assertDoesNotExist()
        compose.onNodeWithText("Added").assertDoesNotExist()
        assertTrue(top("item-u1") < top("rules-changed") && top("rules-changed") < top("item-a3"))
        go("rules-changed")
        compose.onNodeWithText("Added").assertExists()
        compose.onNodeWithText("- Times in **minutes**.", substring = true).assertExists()
        compose.onNodeWithText("202E", substring = true).assertExists()
        compose.onNodeWithText("Taken out").assertExists()
        compose.onNodeWithText("- Times in hours.").assertExists()
        go("rules-changed")
        compose.onNodeWithText("Added").assertDoesNotExist()
    }

    @Test
    fun nothingIsSaidOfWhatIsEmpty() = runTest {
        openLine()
        go("rules-changed")
        compose.onNodeWithText("Added").assertExists()
        compose.onNodeWithText("Taken out").assertDoesNotExist()
    }

    @Test
    fun showOpensTheRulesAndBackLeadsToTheSamePlace() = runTest {
        val long = (11..40).map { say(it, "Message $it\n\nwith more\n\nto read") }
        openLine(more = long)
        go("project-overview", "overview-DECISIONS")
        systemBack()
        settle()
        find("show-rules")
        settle()
        val place = top("show-rules")
        go("show-rules")
        tag("overview-RULES").assert(rulesChosen)
        compose.onNodeWithText("- Ask before a release.").assertExists()
        go("overview-THREADS")
        tag("overview-THREADS").assert(rulesChosen)
        systemBack()
        settle()
        assertEquals(place, top("show-rules"), 1f)
        go("show-rules")
        tag("overview-RULES").assert(rulesChosen)
    }

    @Test
    fun undoIsAskedOnceAndSaysSo() = runTest {
        val fake = openLine()
        tag("undo-rules").assertContentDescriptionEquals("Undo the change of the rules")
        val gate = fake.hold("missions.undoRules")
        go("undo-rules")
        tag("undo-rules").assertIsNotEnabled()
        tag("show-rules").assertExists()
        tap("undo-rules")
        gate.complete(Unit)
        settle()
        assertEquals(
            buildJsonObject {
                put("id", id("shop"))
                put("change", change)
            },
            fake.undoes().single().params,
        )
        words("Change of the rules undone")
        gone("undo-rules")
        tag("rules-changed")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.LiveRegion,
                    LiveRegionMode.Polite,
                )
            )
        go("show-rules")
        compose.onNodeWithText("- Only this.").assertExists()
    }

    @Test
    fun anUndoOnAnotherDeviceShows() = runTest {
        val fake = openLine()
        fake.publish("chat", changed(undone = true, rev = 9))
        settle()
        words("Change of the rules undone")
        gone("undo-rules")
        tag("show-rules").assertExists()
    }

    @Test
    fun whyItFailedStandsBelowAndUndoStays() = runTest {
        val fake = openLine()
        val reason = "The rules were changed again since. Change them under Rules."
        fake.failNext("missions.undoRules", "conflict", reason)
        go("undo-rules")
        compose.onNodeWithText(reason).assertExists()
        words("Rules changed")
        go("undo-rules")
        compose.onNodeWithText(reason).assertDoesNotExist()
        words("Change of the rules undone")
    }

    @Test
    fun withoutAConnectionUndoCannotBePressed() = runTest {
        val fake = openLine()
        fake.disconnect(MachineState.Offline("away"))
        settle()
        tag("undo-rules").assertIsNotEnabled()
        tag("show-rules").assertIsEnabled()
        assertEquals(0, fake.undoes().size)
    }

    @Test
    fun anOlderServerHasNoUndo() = runTest {
        openLine(able = false)
        tag("show-rules").assertExists()
        gone("undo-rules")
    }

    @Test
    fun anArchivedProjectHasNoUndo() = runTest {
        openLine(archivedAt = now)
        tag("show-rules").assertExists()
        gone("undo-rules")
    }

    @Test
    fun aCopyOfTheChatHasOnlyTheWords() = runTest {
        open(others = mapOf("mine" to chat())) {
            shop()
            features = features + "mission-rule-changes"
        }
        go("place-SESSIONS", "session-mine")
        words("Rules changed")
        gone("show-rules")
        gone("undo-rules")
        go("rules-changed")
        compose.onNodeWithText("- Ask before a release.").assertExists()
    }

    @Test
    fun whatIsPressedHasRoomAndStandsInOneLine() = runTest {
        openLine()
        for (name in listOf("rules-changed", "show-rules", "undo-rules")) tag(name)
            .assertHeightIsAtLeast(48.dp)
            .assertWidthIsAtLeast(48.dp)
        assertEquals(top("rules-changed"), top("undo-rules"), 1f)
        val line = tag("item-n2").getBoundsInRoot()
        val words = tag("rules-changed").getBoundsInRoot()
        val undo = tag("undo-rules").getBoundsInRoot()
        assertEquals((words.left - line.left).value, (line.right - undo.right).value, 1f)
    }

    @Test
    fun largeTextPutsTheButtonsBelowAndCutsNothing() = runTest {
        RuntimeEnvironment.setQualifiers("w320dp-h700dp")
        RuntimeEnvironment.setFontScale(2f)
        openLine()
        for (undone in listOf(false, true)) {
            if (undone) {
                find("undo-rules")
                go("undo-rules")
            }
            find("show-rules")
            assertTrue(top("rules-changed") < top("show-rules"))
            val results = mutableListOf<TextLayoutResult>()
            compose
                .onAllNodes(
                    hasAnyAncestor(hasTestTag("item-n2")) and
                        SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult),
                    useUnmergedTree = true,
                )
                .fetchSemanticsNodes()
                .forEach {
                    assertTrue(it.config[SemanticsActions.GetTextLayoutResult].action!!(results))
                }
            assertTrue(results.size >= 2)
            for (it in results) {
                assertFalse(it.multiParagraph.didExceedMaxLines)
                assertTrue(it.multiParagraph.height <= it.size.height)
                val text = it.layoutInput.text.text
                val width = it.multiParagraph.maxIntrinsicWidth
                assertTrue(
                    "$text $width ${it.size}",
                    it.lineCount > 1 || width <= it.size.width + 1,
                )
            }
            assertTrue(tag("show-rules").getBoundsInRoot().right <= 320.dp)
        }
    }
}
