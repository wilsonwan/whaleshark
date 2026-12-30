package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import io.github.wilsonwan.whaleshark.protocol.MISSION_MOVES
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_NAMES
import io.github.wilsonwan.whaleshark.protocol.PlanStep
import io.github.wilsonwan.whaleshark.protocol.StepState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ThreadPageTest : ProjectChatFixture() {
    private val both = listOf(MISSION_THREAD_EDITS, MISSION_THREAD_NAMES)
    private val talk = listOf(ask(1, "Build the cart"), say(2, "On it."))

    private fun listed(state: String) =
        listOf(
            thread("cart", cart.second, state, "one"),
            thread("pay", pay.second, "idle", "two"),
        )

    private fun planned(vararg steps: Pair<String, String>, state: String = "idle") =
        member("one", "cart", state).sessionData {
            putJsonArray("plan") {
                for ((text, how) in steps) addJsonObject {
                    put("text", text)
                    put("state", how)
                }
            }
        }

    private suspend fun TestScope.overview(
        state: String = "resolved",
        features: List<String> = both,
        own: JsonObject = member("one", "cart"),
    ): FakeMachine {
        val fake =
            open(emptyList(), listed(state), mapOf("one" to talk)) {
                shop()
                this.features += features
            }
        fake.change(own)
        openChat()
        go("project-overview")
        return fake
    }

    private suspend fun TestScope.page(
        state: String = "resolved",
        features: List<String> = both,
        own: JsonObject = member("one", "cart"),
    ): FakeMachine {
        val fake = overview(state, features, own)
        val row = "thread-${id("cart")}"
        if (state == "resolved") {
            tag("overview-list").performScrollToNode(hasTestTag("threads-RESOLVED"))
            go("threads-RESOLVED")
        }
        tag("overview-list").performScrollToNode(hasTestTag(row))
        go(row)
        return fake
    }

    private fun changes(fake: FakeMachine) =
        fake.params("missions.changeThread").map { it.getValue("resolved").jsonPrimitive.boolean }

    private fun TestScope.openMenu() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        settle()
    }

    @Test
    fun aResolvedThreadSaysSoAboveTheMessageAndKeepsTheDraft() = runTest {
        val fake = page()
        tag("message").performTextInput("One more thing")
        settle()
        compose
            .onNodeWithText("This thread is resolved. A new message opens it again.")
            .assertIsDisplayed()
        assertTrue(top("thread-bar") < top("message"))
        tag("thread-open-again").assertHeightIsAtLeast(48.dp).performClick()
        settle()
        assertEquals(listOf(false), changes(fake))
        tag("thread-bar").assertDoesNotExist()
        tag("message").assertTextContains("One more thing")
        assertTrue("nothing is sent", fake.params("sessions.send").isEmpty())
    }

    @Test
    fun theBarGoesWhenAMessageOpensTheThread() = runTest {
        val fake = page()
        tag("thread-bar").assertExists()
        fake.resolveThread(id("cart"), false)
        settle()
        tag("thread-bar").assertDoesNotExist()
    }

    @Test
    fun anOlderServerHasNoBar() = runTest {
        page(features = emptyList())
        tag("message").assertExists()
        tag("thread-bar").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun withLargeTextASwipeBringsTheResolvedThreadsBelowTheGoal() = runTest {
        overview()
        tag("overview-goal").assertIsDisplayed()
        tag("overview-THREADS").assertIsDisplayed()
        tag("overview-list").performTouchInput { swipeUp() }
        settle()
        tag("threads-RESOLVED").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        go("threads-RESOLVED")
        tag("overview-list").performTouchInput { swipeUp() }
        settle()
        tag("thread-${id("cart")}").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun withLargeTextTheButtonStandsBelowTheWords() = runTest {
        page()
        val words = compose.onNodeWithText("This thread is resolved.", substring = true)
        val bottom = words.fetchSemanticsNode().boundsInRoot.bottom
        assertTrue(top("thread-open-again") >= bottom - 1)
        tag("thread-open-again").assertIsDisplayed()
        tag("message").assertIsDisplayed()
    }

    @Test
    fun theMenuResolvesAndTheLineStandsOnlyOutsideThePage() = runTest {
        val fake = page("idle")
        openMenu()
        assertTrue(top("thread-RESOLVE") < top("thread-PIN"))
        assertTrue(top("thread-PIN") < top("menu-Rename"))
        tag("thread-RESOLVE").performClick()
        settle()
        assertEquals(listOf(true), changes(fake))
        tag("thread-bar").assertExists()
        tag("undo-line").assertDoesNotExist()
        systemBack()
        settle()
        tag("overview").assertExists()
        tag("undo-line").assertExists()
        tag("undo").performClick()
        settle()
        assertEquals(listOf(true, false), changes(fake))
    }

    @Test
    fun takeOutStandsBetweenPinAndResolveWhenTheServerOffersMoves() = runTest {
        page("idle", features = both + MISSION_MOVES)
        openMenu()
        assertTrue(top("thread-PIN") < top("thread-TAKE_OUT"))
        assertTrue(top("thread-TAKE_OUT") < top("thread-RESOLVE"))
    }

    @Test
    fun theMenuNamesTheThread() = runTest {
        page("idle")
        openMenu()
        tag("menu-Rename").performScrollTo().performClick()
        settle()
        compose.onNodeWithText("Rename the thread").assertExists()
        tag("session-title").performTextReplacement("The basket")
        tag("save-title").performClick()
        settle()
        systemBack()
        settle()
        val row = tag("thread-${id("cart")}").fetchSemanticsNode()
        val heard = row.config[SemanticsProperties.ContentDescription].single()
        assertTrue(heard, heard.startsWith("The basket"))
    }

    @Test
    fun anOlderServerKeepsThePinAndOffersNoName() = runTest {
        page("idle", features = emptyList())
        openMenu()
        tag("thread-PIN").assertExists()
        tag("thread-RESOLVE").assertDoesNotExist()
        tag("menu-Rename").assertDoesNotExist()
    }

    @Test
    fun aSessionOutsideOfProjectsHasTheMenuOfBefore() = runTest {
        open { shop() }
        go("session-mine")
        openMenu()
        tag("menu-Rename").assertExists()
        for (act in ThreadAct.entries) tag("thread-${act.name}").assertDoesNotExist()
        tag("thread-steps").assertDoesNotExist()
    }

    @Test
    fun theHeaderCountsTheStepsAndAPressShowsThem() = runTest {
        val fake =
            page(
                "working",
                own =
                    planned(
                        "Read the rules" to "done",
                        "Write the page" to "doing",
                        "Test it" to "todo",
                        state = "working",
                    ),
            )
        compose.onNodeWithText("1 of 3 steps", useUnmergedTree = true).assertExists()
        val count = tag("thread-steps").fetchSemanticsNode()
        assertTrue(count.touchBoundsInRoot.height >= with(compose.density) { 48.dp.toPx() } - 1)
        val before = top("timeline")
        tag("thread-steps").performClick()
        settle()
        tag("steps-card").assertExists()
        assertEquals("the conversation stays", before, top("timeline"))
        val states =
            compose.onAllNodesWithTag("step").fetchSemanticsNodes().map {
                it.config.getOrNull(SemanticsProperties.StateDescription)
            }
        assertEquals(listOf("Done", "In progress", "To do"), states)
        fake.change(
            planned(
                "Read the rules" to "done",
                "Write the page" to "done",
                "Test it" to "doing",
                state = "working",
            )
        )
        settle()
        compose
            .onNode(hasText("2 of 3 steps") and hasAnyAncestor(hasTestTag("steps-card")))
            .assertExists()
        tag("close-steps").performClick()
        settle()
        tag("steps-card").assertDoesNotExist()
        tag("thread-steps").performClick()
        settle()
        fake.change(member("one", "cart"))
        settle()
        tag("steps-card").assertDoesNotExist()
        tag("thread-steps").assertDoesNotExist()
    }

    @Test
    fun aPageWithoutStepsCountsNone() = runTest {
        page("idle")
        tag("thread-steps").assertDoesNotExist()
    }

    @Test
    fun oneStepIsOneStep() {
        val steps = listOf(PlanStep("Look", StepState.TODO))
        assertEquals("0 of 1 step", steps.counted())
    }
}

@RunWith(RobolectricTestRunner::class)
class ThreadCountTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun theCountIsWholeWhereTheLineIsNarrow() {
        val steps =
            List(30) {
                PlanStep("Water bed $it", if (it < 12) StepState.DONE else StepState.TODO)
            }
        compose.runOnUiThread {
            compose.activity.setContent {
                Column {
                    for (width in listOf(300.dp, 80.dp)) Box(Modifier.width(width)) {
                        StepsCount(steps, open = null)
                    }
                }
            }
        }
        val counts = compose.onAllNodesWithText("12 of 30 steps", useUnmergedTree = true)
        val (wide, narrow) =
            List(2) {
                val found = mutableListOf<TextLayoutResult>()
                counts[it].performSemanticsAction(SemanticsActions.GetTextLayoutResult) { read ->
                    check(read(found))
                }
                found.single()
            }
        assertTrue(narrow.size.width < wide.size.width)
        assertFalse(narrow.hasVisualOverflow)
        assertTrue(narrow.size.width >= narrow.multiParagraph.maxIntrinsicWidth - 1)
    }
}
