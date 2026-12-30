package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MISSION_NAMES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val GREETING = "project-greeting"
private const val QUIET = "No messages yet."

/** What stands at the beginning of the chat of a project. */
class ProjectGreetingTest : ProjectChatFixture() {
    private fun FakeMachine.greets(
        opening: String? = "waits",
        standIn: List<String> = listOf("goal", "folder"),
        title: String = "New shop",
        archivedAt: Long? = null,
        names: Boolean = true,
    ): JsonObject {
        val row =
            missions.add(
                "shop",
                title,
                session = "chat",
                folders = listOf(if ("folder" in standIn) ScriptedMissions.PRIVATE else "p"),
                opening = opening,
                standIn = standIn,
                archivedAt = archivedAt,
            )
        missions(row)
        if (names) features = features + MISSION_NAMES
        return row
    }

    private suspend fun TestScope.begin(
        timeline: List<JsonObject> = emptyList(),
        prepare: suspend FakeMachine.() -> Unit = { greets() },
    ): FakeMachine {
        val fake = open(timeline, emptyList(), prepare = prepare)
        openChat()
        settle()
        return fake
    }

    private fun words() =
        compose
            .onNode(hasAnyAncestor(hasTestTag(GREETING)) and hasText("New shop", substring = true))
            .fetchSemanticsNode()
            .config[SemanticsProperties.Text]
            .single()
            .text

    private fun box() =
        tag("message").fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    private fun FakeMachine.asked(method: String) = calls.count { it.method == method }

    @Test
    fun aProjectThatWaitsSaysHowToBegin() = runTest {
        val fake = begin()
        assertTrue(words().startsWith("“New shop” is ready."))
        assertFalse("goal" in words())
        compose.onNodeWithText(QUIET).assertDoesNotExist()
        for (name in listOf("plan", "folder", "ideas")) tag("greeting-$name")
            .assertIsEnabled()
            .assertHeightIsAtLeast(touchTarget)
        assertEquals(1, fake.reads())
        tag("message").assertIsNotFocused()
        tag(GREETING).assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
    }

    @Test
    fun aGoalThatWasGivenIsNamed() = runTest {
        begin { greets(standIn = listOf("folder")) }
        assertTrue("its goal is saved" in words())
    }

    @Test
    fun aProjectThatBeginsSaysWhatComes() = runTest {
        begin { greets("begins", standIn = listOf("folder")) }
        assertTrue("first looks at what you gave it, and suggests where to begin." in words())
        assertTrue("Nothing starts before you say so." in words())
        assertFalse("folder" in words())
    }

    @Test
    fun aProjectWithOnlyFilesNamesNeitherAGoalNorAFolder() = runTest {
        begin { greets("begins") }
        assertTrue("first looks at what you gave it" in words())
        assertFalse("goal" in words())
        assertFalse("folder" in words())
    }

    @Test
    fun aWordOfALaterServerIsReadAsWaits() = runTest {
        begin { greets("sings") }
        assertTrue(words().startsWith("“New shop” is ready."))
    }

    @Test
    fun aProjectFromBeforeAndAnOlderServerHaveNoGreeting() = runTest {
        val fake = begin { greets(opening = null, standIn = emptyList()) }
        gone(GREETING)
        compose.onNodeWithText(QUIET).assertExists()
        assertEquals(1, fake.reads())
    }

    @Test
    fun anOlderServerIsNotAsked() = runTest {
        val fake = begin { greets(opening = null, standIn = emptyList(), names = false) }
        gone(GREETING)
        compose.onNodeWithText(QUIET).assertExists()
        assertEquals(0, fake.reads())
    }

    @Test
    fun nothingIsSaidUntilItIsKnown() = runTest {
        val fake = open(threads = emptyList(), prepare = { greets() })
        val gate = fake.hold("missions.get")
        openChat()
        gone(GREETING)
        compose.onNodeWithText(QUIET).assertDoesNotExist()
        gate.complete(Unit)
        settle()
        tag(GREETING).assertExists()
    }

    @Test
    fun itStaysAboveTheMessages() = runTest {
        val fake = begin(listOf(ask(1, "Plant the beans"), say(2, "Where?")))
        val message = compose.onNodeWithText("Plant the beans").assertIsDisplayed()
        assertTrue(top(GREETING) < message.fetchSemanticsNode().boundsInRoot.top)
        change(fake, fake.greets(title = "Garden"))
        compose
            .onNode(hasAnyAncestor(hasTestTag(GREETING)) and hasText("“Garden”", substring = true))
            .assertExists()
    }

    private suspend fun TestScope.change(fake: FakeMachine, entity: JsonObject) {
        fake.change(entity)
        settle()
    }

    @Test
    fun aLongChatOpensAtItsEndAndTheGreetingWaitsForItsBeginning() = runTest {
        begin((1..80).map { say(it, "Line $it") })
        compose.onNodeWithText("Line 80").assertIsDisplayed()
        gone(GREETING)
        repeat(12) {
            if (shows(GREETING)) return@repeat
            tag("timeline").performScrollToIndex(0)
            settle()
        }
        assertTrue(
            top(GREETING) < compose.onNodeWithText("Line 1").fetchSemanticsNode().boundsInRoot.top
        )
        tag("jump-latest").performClick()
        settle()
        compose.onNodeWithText("Line 80").assertIsDisplayed()
    }

    @Test
    fun aStartingPointWritesOnceAndSendsNothing() = runTest {
        val fake = begin()
        tag("message").performTextInput("Hello")
        tap("greeting-plan")
        settle()
        val plan = box()
        assertTrue(plan.startsWith("Hello\n\n"))
        assertTrue("make a plan" in plan)
        tag("message").assertIsFocused()
        tap("greeting-plan")
        settle()
        assertEquals(plan, box())
        tap("greeting-ideas")
        settle()
        assertTrue(box().startsWith(plan))
        assertTrue("collect ideas" in box())
        tag("greeting-ideas").assertExists()
        assertEquals(0, fake.asked("sessions.send"))
        assertEquals(0, fake.asked("sessions.create"))
    }

    @Test
    fun addingAFolderOpensTheMenuInTheSettingsAndLeadsBackToTheChat() = runTest {
        val fake = begin()
        go("greeting-folder")
        tag("settings-list").assertExists()
        tag("project-add-folder").assertExists()
        go("project-add-folder", "project-folder-not-now")
        go("settings-close")
        tag("settings-list").assertDoesNotExist()
        tag("conversation").assertExists()
        go("greeting-folder", "project-add-folder", "project-folder-agree", "project-in-p")
        assertEquals(1, fake.asked("missions.update"))
        go("settings-close")
        tag("conversation").assertExists()
        tag("overview").assertDoesNotExist()
    }

    @Test
    fun awayTheWordsCanStillBeWritten() = runTest {
        val fake = begin()
        fake.drop()
        settle()
        tag(GREETING).assertExists()
        tag("greeting-folder").assertIsNotEnabled()
        tap("greeting-ideas")
        settle()
        assertTrue("collect ideas" in box())
    }

    @Test
    fun anArchivedProjectOffersNothing() = runTest {
        open(threads = emptyList(), prepare = { greets(archivedAt = now) })
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}")
        assertTrue(words().startsWith("“New shop” is ready."))
        gone("greeting-plan")
        gone("greeting-folder")
    }

    @Test
    fun theOverviewDoesNotShowTheNameAsAGoal() = runTest {
        val fake = begin()
        go("project-overview")
        compose.onNodeWithText("No goal yet").assertExists()
        go("overview-goal")
        tag("settings-goal").assertIsDisplayed()
        go("settings-close")
        go("project-goal-add")
        tag("text-field").performTextInput("People can order.")
        settle()
        go("save-text", "settings-back", "settings-close")
        compose.onNodeWithText("No goal yet").assertDoesNotExist()
        val sent = fake.params("missions.update").single()
        assertEquals("People can order.", sent.getValue("goal").jsonPrimitive.content)
        systemBack()
        settle()
        assertTrue("its goal is saved" in words())
    }

    @Test
    fun thePageThatWaitsShowsTheSameGreetingAtTheSamePlace() = runTest {
        val fake = open(threads = emptyList(), prepare = { greets(opening = null) })
        go("place-MISSIONS", "project-new")
        tag("project-title").performTextInput("New shop two")
        settle()
        go("project-send")
        tag("project-starting").assertExists()
        compose.onNodeWithText("The coordinator has not started yet.").assertDoesNotExist()
        val before = tag(GREETING).getUnclippedBoundsInRoot()
        tap("greeting-ideas")
        settle()
        val made = ScriptedMissions.id("made-1")
        fake.change(
            FakeMachine.session("coach").sessionData {
                put("title", JsonPrimitive("Coach"))
                put("mission", JsonObject(mapOf("id" to JsonPrimitive(made))))
            }
        )
        fake.change(
            fake.missions.add(
                "made-1",
                "New shop two",
                session = "coach",
                opening = "waits",
                standIn = listOf("goal", "folder"),
            )
        )
        settle()
        tag("project-starting").assertDoesNotExist()
        assertEquals(before, tag(GREETING).getUnclippedBoundsInRoot())
        tag("message").assertIsFocused()
        assertTrue("collect ideas" in box())
        assertEquals(0, fake.asked("sessions.send"))
    }
}
