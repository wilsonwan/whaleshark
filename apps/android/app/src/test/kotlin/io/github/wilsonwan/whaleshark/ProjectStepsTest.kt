package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** What the chat of a project shows of the steps of its coordinator, with the switch on and off. */
@Config(qualifiers = "w400dp-h900dp")
class ProjectStepsTest : ProjectChatFixture() {
    private val threadLost = "A thread could not be started."

    private fun starting(seq: Int, status: String = "failed") =
        JsonObject(
            step(seq) +
                mapOf(
                    "status" to JsonPrimitive(status),
                    "tool" to
                        buildJsonObject {
                            put("kind", "other")
                            put("name", "mcp__whaleshark__mission_start_session")
                            put("summary", JsonNull)
                            put("input", "{}")
                            put("output", "The folder is gone.")
                            put("outputTruncated", false)
                        },
                )
        )

    private val task =
        listOf(
            ask(1, "Build the cart"),
            step(2),
            say(3, "I start a thread for it."),
            step(4),
            line(5, STARTED, cart),
            step(6),
            say(7, "It is on its way."),
        )

    private fun count(name: String) = compose.onAllNodesWithTag(name).fetchSemanticsNodes().size

    private fun TestScope.openMenu() {
        compose.onNodeWithContentDescription("Menu").performClick()
        settle()
    }

    private fun TestScope.switchSteps() {
        openMenu()
        tag("project-steps").performScrollTo().performClick()
        settle()
        dismissSheet()
        settle()
    }

    @Test
    fun aTaskShowsTheMessagesAndTheLinesAndNothingBetweenThem() = runTest {
        open(task)
        openChat()
        gone("steps")
        for (name in listOf("item-u1", "item-a3", "item-a7")) tag(name).assertIsDisplayed()
        assertTrue(top("item-a3") < top("thread-line-${id("cart")}"))
        assertTrue(top("thread-line-${id("cart")}") < top("item-a7"))
        switchSteps()
        assertEquals(2, count("steps"))
        switchSteps()
        gone("steps")
    }

    @Test
    fun minimalKeepsTheFailedCommandAndAllStepsWithEitherProjectSetting() = runTest {
        app.reading.mode(ReaderMode.MINIMAL)
        val last = step(4)
        val failed = JsonObject(last.getValue("tool").jsonObject + ("exitCode" to JsonPrimitive(2)))
        open(
            listOf(
                ask(1, "Check the cart"),
                step(2),
                say(3, "Checking the price"),
                JsonObject(last + ("tool" to failed)),
                say(5, "The check failed."),
            )
        )
        openChat()
        repeat(2) {
            gone("item-a3")
            tag("item-a5").assertIsDisplayed()
            tag("step-s4").assertIsDisplayed()
            gone("step-s2")
            gone("failed-steps")
            assertEquals(1, count("steps"))
            go("steps")
            compose.onNodeWithText("2 commands").assertIsDisplayed()
            tag("steps-summary").assertContentDescriptionEquals("1 failed")
            dismissSheet()
            settle()
            switchSteps()
        }
    }

    @Test
    fun theLineOfWhatItDoesNowNamesNoStep() = runTest {
        val running =
            JsonObject(
                step(8) + mapOf("status" to JsonPrimitive("running"), "duration" to JsonNull)
            )
        open(task + running, chat = member("chat", state = "working"))
        openChat()
        tag("working").assertTextContains("Working").assertHasNoClickAction()
        assertFalse(words("working").any { "pnpm" in it })
        app.phone.projectSteps(true)
        settle()
        tag("working").assertHasClickAction()
        assertTrue(words("working").any { "pnpm" in it })
    }

    private fun words(name: String) =
        tag(name).fetchSemanticsNode().config[SemanticsProperties.Text].map { it.text }

    @Test
    fun whatFailedForGoodIsOneSentenceThatOpensToTheCall() = runTest {
        open(listOf(ask(1, "Build it"), step(2), starting(3), say(4, "It did not work.")))
        openChat()
        gone("steps")
        tag("failed-steps")
            .assert(hasContentDescription(threadLost))
            .assertHeightIsAtLeast(48.dp)
            .assertHasClickAction()
        assertTrue(top("item-a4") < top("failed-steps"))
        go("failed-steps")
        tag("steps-list").assertExists()
        compose.onNodeWithText("mission_start_session", substring = true).assertExists()
        dismissSheet()
        app.phone.projectSteps(true)
        settle()
        gone("failed-steps")
    }

    @Test
    fun aSecondTryThatWorksLeavesNoTrace() = runTest {
        open(listOf(ask(1, "Build it"), starting(2), starting(3, "done"), say(4, "Done.")))
        openChat()
        gone("steps")
        gone("failed-steps")
    }

    @Test
    fun aFailureIsToldOnceTheAgentRests() = runTest {
        val fake =
            open(
                listOf(ask(1, "Build it"), starting(2), say(3, "It did not work.")),
                chat = member("chat", state = "working"),
            )
        openChat()
        gone("failed-steps")
        fake.change(member("chat", state = "done"))
        settle()
        tag("failed-steps").assertIsDisplayed()
    }

    @Test
    fun largeTextWrapsTheWholeSentence() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        val edit =
            JsonObject(
                step(3) +
                    mapOf(
                        "status" to JsonPrimitive("failed"),
                        "tool" to
                            buildJsonObject {
                                put("kind", "edit")
                                put("changesOmitted", 0)
                                putJsonArray("changes") {
                                    addJsonObject {
                                        put("change", "modified")
                                        put("path", "cart.ts")
                                        put("binary", false)
                                        put("linesOmitted", 0)
                                        putJsonArray("hunks") {}
                                    }
                                }
                            },
                    )
            )
        open(listOf(ask(1, "Build it"), starting(2), edit, say(4, "No.")))
        openChat()
        val layouts = mutableListOf<TextLayoutResult>()
        compose
            .onNodeWithText("$threadLost A file could not be changed.", useUnmergedTree = true)
            .assertIsDisplayed()
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(layouts))
            }
        assertTrue(layouts.single().lineCount > 2)
        assertFalse(layouts.single().hasVisualOverflow)
        openMenu()
        tag("project-steps").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun theSwitchIsInTheMenuOfTheOpenChatAloneAndHoldsForAll() = runTest {
        open(task, others = mapOf("one" to listOf(ask(1, "Do it"), step(2))))
        openChat()
        openMenu()
        val row = tag("project-steps").performScrollTo()
        row.assert(isToggleable())
        assertEquals(ToggleableState.Off, state())
        assertTrue(top("project-steps") < top("menu-Pin"))
        row.performClick()
        settle()
        assertEquals(ToggleableState.On, state())
        assertTrue(app.phone.projectSteps)
        dismissSheet()
        settle()
        switchSteps()
        go("thread-line-${id("cart")}")
        tag("steps").assertExists()
        openMenu()
        gone("project-steps")
    }

    private fun state() =
        tag("project-steps").fetchSemanticsNode().config[SemanticsProperties.ToggleableState]

    @Test
    fun anArchivedProjectHasTheSwitchToo() = runTest {
        open(task) { shop(archivedAt = now) }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}")
        gone("steps")
        switchSteps()
        tag("timeline").performScrollToNode(hasTestTag("steps"))
    }

    private fun long(seq: Int) = say(seq, "Message $seq\n\nwith more\n\nto read")

    private fun mixed(messages: Int = 20) =
        listOf(ask(1, "Begin")) + (1..messages).flatMap { listOf(step(it * 2), long(it * 2 + 1)) }

    private fun placeOf(name: String) = tag(name).fetchSemanticsNode().positionInRoot.y

    @Test
    fun whatStandsAtTheTopStaysThere() = runTest {
        open(mixed())
        openChat()
        tag("timeline").performScrollToIndex(6)
        settle()
        val place = placeOf("item-a11")
        assertTrue(placeOf("item-a9") < place)
        repeat(2) {
            switchSteps()
            assertEquals(place, placeOf("item-a11"), 1f)
        }
    }

    @Test
    fun manyStepsAboveTheTopDoNotMoveIt() = runTest {
        open(mixed(messages = 200))
        openChat()
        repeat(12) {
            tag("timeline").performScrollToIndex(0)
            settle()
        }
        tag("item-u1").assertIsDisplayed()
        tag("timeline").performScrollToIndex(181)
        settle()
        val place = placeOf("item-a361")
        assertTrue(placeOf("item-a359") < place)
        repeat(2) {
            switchSteps()
            assertEquals(place, placeOf("item-a361"), 1f)
        }
    }

    @Test
    fun theRowAfterAStepAtTheTopTakesItsPlace() = runTest {
        app.phone.projectSteps(true)
        open(mixed())
        openChat()
        tag("timeline").performScrollToIndex(11)
        settle()
        val place = placeOf("item-a11")
        tag("timeline").performScrollToIndex(10)
        settle()
        assertTrue(placeOf("item-a11") > place + 1)
        switchSteps()
        assertEquals(place, placeOf("item-a11"), 1f)
    }

    @Test
    fun theEndStaysTheEnd() = runTest {
        open(mixed())
        openChat()
        tag("item-a41").assertIsDisplayed()
        repeat(2) {
            switchSteps()
            tag("item-a41").assertIsDisplayed()
            gone("jump-latest")
        }
    }

    private fun steps(between: IntRange) =
        listOf(ask(1, "Begin")) + between.map(::step) + long(between.last + 1)

    @Test
    fun pagesOfStepsDoNotEndTheWayToTheBeginning() = runTest {
        open(steps(2..400))
        openChat()
        repeat(12) { settle() }
        compose.onNodeWithText("Begin").assertIsDisplayed()
        tag("item-a401").assertIsDisplayed()
        gone("steps")
    }

    @Test
    fun aPlaceAtAHiddenStepIsTheLastRowBeforeIt() = runTest {
        open(steps(2..400) + (402..460).map(::long))
        openChat()
        tag("item-a460").assertIsDisplayed()
        shell.machines.value!!.single().sessions!!.place = SessionPlace("chat", "s200", 200)
        repeat(20) { settle() }
        compose.onNodeWithText("Begin").assertIsDisplayed()
        find("item-a401").assertIsDisplayed()
    }
}
