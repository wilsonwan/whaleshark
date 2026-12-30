package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MISSION_MOVES
import io.github.wilsonwan.whaleshark.protocol.MISSION_NAMES
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREADS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MovingIntoProjectTest : ProjectChatFixture() {
    private suspend fun TestScope.openWith(
        archivedAt: Long? = null,
        more: suspend FakeMachine.() -> Unit = {},
    ) = open {
        features += listOf(MISSION_MOVES, MISSION_NAMES)
        change(
            FakeMachine.session("mine").sessionData {
                put("title", "Mail templates")
                put("lastActivity", now)
            }
        )
        shop(archivedAt)
        missions(
            missions.add("paused", "Night shift", icon = "").sessionData { put("pausedAt", 5) },
            missions.add("old", "Old shop", archivedAt = 3),
        )
        more()
    }

    private fun TestScope.openProjects(session: String = "mine") {
        settle()
        more(session)
        settle()
        tag("menu-into-project").performScrollTo()
        go("menu-into-project")
    }

    private fun type(words: String) = tag("into-project-search").performTextReplacement(words)

    private fun FakeMachine.sent(method: String) = params(method)

    private fun inConversation() {
        tag("conversation").assertExists()
        gone("into-project-question")
    }

    @Test
    fun aSessionBecomesAThreadAndBackLeadsToTheProject() = runTest {
        val fake = openWith()
        openProjects()
        tag("into-project-search").assertIsFocused()
        gone("into-project-${id("old")}")
        tag("into-project-${id("paused")}")
            .assertIsNotEnabled()
            .assertTextContains("Paused. Resume it first.")
        gone("into-new-project")
        type("SHÖP")
        gone("into-project-${id("paused")}")
        go("into-project-${id("shop")}")
        val question = tag("into-project-question").fetchSemanticsNode().config
        val title = question[SemanticsProperties.Text].joinToString("") { it.text }
        assertTrue(title, "Mail templates" in title && "New shop" in title)
        assertEquals(emptyList<JsonObject>(), fake.sent("missions.addSession"))
        go("into-project-move")
        val sent = fake.sent("missions.addSession").single()
        assertEquals(setOf("id", "session"), sent.keys)
        assertEquals(JsonPrimitive("mine"), sent["session"])
        inConversation()
        loaded("message")
        systemBack()
        settle()
        tag("overview").assertExists()
        assertEquals(
            1,
            compose.onAllNodesWithTag("thread-${id("of-mine")}").fetchSemanticsNodes().size,
        )
    }

    @Test
    fun backKeepsTheSearchUntilTheProjectListCloses() = runTest {
        val fake = openWith()
        openProjects()
        type("Letters")
        go("into-new-project", "menu-back")
        tag("into-new-project").assertTextContains("Make “Letters”")
        go("menu-back")
        tag("menu-into-project").performScrollTo()
        go("menu-into-project")
        gone("into-new-project")
        tag("into-project-${id("shop")}").assertIsEnabled()
        assertEquals(emptyList<JsonObject>(), fake.sent("missions.create"))
    }

    @Test
    fun onlyAnOwnSessionOfAServerThatMovesHasTheEntry() = runTest {
        val fake = open {
            change(
                FakeMachine.session("archived").sessionData {
                    put("archivedAt", 4)
                    put("lastActivity", now)
                }
            )
            shop()
        }
        settle()
        more("mine")
        gone("menu-into-project")
        dismissSheet()
        fake.features += MISSION_MOVES
        fake.disconnect(MachineState.Idle)
        fake.connect()
        settle()
        more("mine")
        settle()
        tag("menu-into-project").assertIsEnabled()
        dismissSheet()
        fake.change(
            FakeMachine.session("mine").sessionData {
                put("lastActivity", now)
                put("parent", "elsewhere")
            }
        )
        settle()
        fake.disconnect(MachineState.Idle)
        settle()
        assertFalse(checkNotNull(sessions()).directoryRow("mine").movesIntoProject)
        assertFalse(checkNotNull(sessions()).directoryRow("one").movesIntoProject)
    }

    private fun sessions() = shell.machines.value?.single()?.sessions

    private fun MachineSessions.directoryRow(id: String) =
        checkNotNull(shownDirectory().session(id)?.let(shownDirectory()::sessionRow))

    @Test
    fun aHigherPermissionIsLoweredOnlyWhenThePersonSaysSo() = runTest {
        val fake = openWith { moves.tooHigh += "mine" }
        openProjects()
        go("into-project-${id("shop")}", "into-project-move")
        assertFalse("lowerMode" in fake.sent("missions.addSession").single())
        tag("into-project-move").assertTextEquals("Move and lower it")
        tag("into-project-question").assertTextContains("Lower the permission", substring = true)
        go("into-project-move")
        assertEquals(JsonPrimitive(true), fake.sent("missions.addSession").last()["lowerMode"])
        inConversation()
    }

    @Test
    fun tryingAgainAfterARefusalDoesNotGivePermissionToLowerTheMode() = runTest {
        val fake = openWith { moves.tooHigh += "mine" }
        openProjects()
        go("into-project-${id("shop")}", "into-project-move")
        fake.moves.refusal = "session_busy" to "It is busy."
        go("into-project-move")
        tag("into-project-move").assertTextEquals("Try again")
        fake.moves.refusal = null
        go("into-project-move")
        assertFalse("lowerMode" in fake.sent("missions.addSession").last())
        tag("into-project-move").assertTextEquals("Move and lower it")
    }

    @Test
    fun aRefusalStaysUntilItWorks() = runTest {
        val fake = openWith { moves.refusal = "limit_reached" to "The project has no room left." }
        openProjects()
        go("into-project-${id("shop")}", "into-project-move")
        compose.onNodeWithText("The project has no room left.").assertExists()
        tag("into-project-move").assertTextEquals("Try again").assertIsEnabled()
        val held = fake.hold("missions.addSession")
        fake.moves.refusal = null
        go("into-project-move")
        tag("into-project-move").assertTextEquals("Moving…").assertIsNotEnabled()
        tag("into-project-cancel").assertIsNotEnabled()
        held.complete(Unit)
        settle()
        inConversation()
    }

    @Test
    fun aNewProjectIsMadeOnceAlsoWhenTheSessionCannotMove() = runTest {
        val fake = openWith { moves.refusal = "session_busy" to "It is busy." }
        openProjects()
        type("n".repeat(1000))
        tag("into-new-project").assertIsNotEnabled().assertTextContains("The name is too long.")
        type("New shop")
        gone("into-new-project")
        type("Letters")
        tag("into-new-project").assertTextContains("Make “Letters”")
        go("into-new-project")
        assertEquals(emptyList<JsonObject>(), fake.sent("missions.create"))
        go("into-project-move")
        val made = fake.sent("missions.create").single()
        assertEquals(JsonPrimitive("Letters"), made["title"])
        assertEquals(setOf("title", "icon", "coordinator", "worker"), made.keys - "color")
        tag("into-project-made").assertTextContains("“Letters” was made", substring = true)
        compose.onNodeWithText("It is busy.").assertExists()
        fake.moves.refusal = null
        go("into-project-move")
        assertEquals(1, fake.sent("missions.create").size)
        val moves = fake.sent("missions.addSession")
        assertEquals(2, moves.size)
        assertEquals(moves[0], moves[1])
        inConversation()
    }

    @Test
    fun theAnswerCanComeBeforeTheList() = runTest {
        val fake = openWith()
        openProjects()
        go("into-project-${id("shop")}")
        fake.holdDirectory = true
        go("into-project-move")
        gone("conversation")
        tag("into-project-question").assertExists()
        fake.flushDirectory()
        settle()
        inConversation()
    }

    @Test
    fun aClosedSheetOpensNothing() = runTest {
        val fake = openWith()
        openProjects()
        go("into-project-${id("shop")}")
        val held = fake.hold("missions.addSession")
        go("into-project-move")
        dismissSheet()
        settle()
        held.complete(Unit)
        settle()
        gone("conversation")
        gone("session-mine")
    }

    @Test
    fun aThreadThatMovedInCanLeaveAndComeBack() = runTest {
        val fake = openWith()
        openProjects()
        go("into-project-${id("shop")}", "into-project-move")
        loaded("message")
        compose.onNodeWithContentDescription("Menu").performClick()
        settle()
        tag("menu-into-project").assertDoesNotExist()
        tag("thread-TAKE_OUT").performScrollTo().assertIsEnabled()
        go("thread-TAKE_OUT")
        tag("open-taken-out").assertIsEnabled()
        assertEquals(
            JsonPrimitive(id("of-mine")),
            fake.sent("missions.takeOut").single()["thread"],
        )
        tag("conversation").assertExists()
        assertEquals(null, checkNotNull(sessions()).directoryRow("mine").session.mission)
        fake.moves.refusal = "project_paused" to "The project is paused."
        go("undo")
        compose.onNodeWithText("This project is paused.", substring = true).assertExists()
        fake.moves.refusal = null
        go("dismiss-project-problem")
        compose.onNodeWithContentDescription("Menu").performClick()
        settle()
        tag("menu-into-project").performScrollTo().assertIsEnabled()
    }

    @Test
    fun aResolvedThreadMissingFromTheDirectoryCanLeaveFromALaterPage() = runTest {
        val fake =
            open(threads = emptyList()) {
                features += listOf(MISSION_MOVES, MISSION_THREADS, MISSION_THREAD_EDITS)
                shop(parts = listOf(part("pay", pay.second, "done", session = "two")))
                answers("missions.threads") { params ->
                    val first = params["before"] == null
                    val row =
                        if (first) thread("cart", cart.second, "working", "one")
                        else thread("pay", pay.second, "resolved", "two", origin = "moved")
                    buildJsonObject {
                        putJsonArray("threads") {
                            val data = row.getValue("data").jsonObject
                            add(JsonObject(data + ("id" to row.getValue("id"))))
                        }
                        put("next", 2.takeIf { first })
                    }
                }
                answers("missions.takeOut") { buildJsonObject {} }
            }
        openChat()
        go("project-overview", "threads-RESOLVED")
        val row = "thread-${id("pay")}"
        tag("overview-list").performScrollToNode(hasTestTag(row))
        tag(row).performTouchInput { longClick() }
        settle()
        tag("thread-TAKE_OUT").performScrollTo().assertIsEnabled()
        assertEquals(JsonPrimitive(2), fake.sent("missions.threads").last()["before"])
        go("thread-TAKE_OUT")
        assertEquals(JsonPrimitive(id("pay")), fake.sent("missions.takeOut").single()["thread"])
    }

    @Test
    fun undoBringsTheThreadBack() = runTest {
        val fake = openWith()
        openProjects()
        go("into-project-${id("shop")}", "into-project-move")
        loaded("message")
        tag("message").performTextInput("Check the letterhead")
        settle()
        compose.onNodeWithContentDescription("Menu").performClick()
        settle()
        tag("thread-TAKE_OUT").performScrollTo()
        go("thread-TAKE_OUT")
        tag("message").assertTextContains("Check the letterhead")
        go("undo")
        tag("message").assertTextContains("Check the letterhead")
        assertEquals(2, fake.sent("missions.addSession").size)
        assertEquals(
            id("shop"),
            checkNotNull(sessions()).directoryRow("mine").session.mission?.id,
        )
        gone("undo-line")
    }

    @Test
    fun aThreadThatBeganInTheProjectSaysWhyItStays() = runTest {
        open(threads = listOf(thread("cart", cart.second, "working", "one", origin = "later"))) {
            features += MISSION_MOVES
            shop()
        }
        openChat()
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", "one"))) }
        settle()
        loaded("message")
        compose.onNodeWithContentDescription("Menu").performClick()
        settle()
        tag("thread-TAKE_OUT")
            .performScrollTo()
            .assertIsNotEnabled()
            .assertTextContains("It began in this project and stays in it.")
    }
}
