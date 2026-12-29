package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class MissionResultsTest : ShellFixture() {
    private val now = System.currentTimeMillis()

    private fun id(name: String) = ScriptedMissions.id(name)

    private fun TestScope.settle() = repeat(4) { flush() }

    private fun session(id: String, title: String, part: String? = null, of: String? = "shop") =
        FakeMachine.session(id).sessionData {
            put("title", title)
            put("lastActivity", now)
            if (of != null)
                putJsonObject("mission") {
                    put("id", id(of))
                    if (part != null) put("part", id(part))
                }
        }

    private fun thread(id: String, title: String, session: String?) = buildJsonObject {
        put("kind", "mission-thread")
        put("id", id(id))
        put("seq", 1)
        putJsonObject("data") {
            put("mission", id("shop"))
            put("title", title)
            put("state", if (session == null) "suggested" else "idle")
            put("since", now)
            put("session", session)
            put("about", "")
            put("origin", "coordinator")
            put("resolvedAt", null as Long?)
            put("resolvedBy", null as String?)
            put("createdAt", now)
        }
    }

    private suspend fun TestScope.search(words: String) {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    session("mine", "Shop notes", of = null),
                    session("chat", "The plan"),
                    session("worker", "Try the window", "window"),
                    thread("window", "Fix the shop window", "worker"),
                    thread("rules", "Write the shop rules", null),
                ),
                mapOf(
                    "chat" to
                        listOf(
                            buildJsonObject {
                                put("kind", "user")
                                put("id", "u1")
                                put("seq", 1)
                                put("rev", 1)
                                put("time", now)
                                put("text", "The kites hang in the shop")
                            }
                        )
                ),
            )
        fake.conversationSearch()
        fake.missions(
            fake.missions.add(
                "shop",
                "New shop",
                "",
                session = "chat",
                parts =
                    listOf(
                        part("window", "Fix the shop window", "working", session = "worker"),
                        part("rules", "Write the shop rules", "next"),
                    ),
            )
        )
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        tap("search")
        tag("session-search").performTextInput(words)
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(300)
        settle()
    }

    private fun TestScope.opens(row: String, shows: () -> Unit) {
        tag("sessions").performScrollToNode(hasTestTag(row))
        tap(row)
        settle()
        shows()
        systemBack()
        settle()
        tag("session-search").assertTextContains("shop")
        tag("project-p").assertIsSelected()
        tag(row).assertIsDisplayed()
    }

    @Test
    fun backFromWhatWasFoundLeadsToTheSearch() = runTest {
        search("shop")
        tag("project-p").performScrollTo().performClick()
        settle()
        opens("session-worker") {
            compose.onNodeWithText("New shop", substring = true).assertExists()
            tag("project-overview").assertDoesNotExist()
        }
        opens("inside-chat") { tag("project-overview").assertExists() }
    }

    @Test
    fun aProjectOpensAtItsChatAndAThreadThatHasNotStartedAtTheOverview() = runTest {
        search("shop")
        tap("found-project-${id("shop")}")
        settle()
        compose.onNodeWithText("Message the coordinator").assertExists()
        tag("overview").assertDoesNotExist()
        systemBack()
        settle()
        tap("found-thread-${id("rules")}")
        settle()
        tag("overview").assertExists()
        systemBack()
        settle()
        tag("session-search").assertTextContains("shop")
        tag("found-thread-${id("rules")}").assertIsDisplayed()
    }

    @Test
    fun aPlaceInAChatHasTheNameOfTheProjectAsItsTitle() = runTest {
        search("kites")
        tag("inside-chat")
            .assertContentDescriptionContains("New shop\u2069, Project", substring = true)
        tag("session-chat").assertDoesNotExist()
    }
}
