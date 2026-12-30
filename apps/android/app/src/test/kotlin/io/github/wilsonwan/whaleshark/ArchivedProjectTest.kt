package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.protocol.START_ANEW
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ArchivedProjectTest : ProjectChatFixture() {
    private val archived = hasText("This project is archived.")
    private val alone = hasText("This session is archived.")

    private fun FakeMachine.entity(archivedAt: Long?) =
        missions.add(
            "shop",
            "New shop",
            session = "chat",
            parts = listOf(part("pay", pay.second, "working", session = "two")),
            archivedAt = archivedAt,
        )

    /** What a server lists once the project is put away, or is back without [archivedAt]. */
    private suspend fun TestScope.listed(fake: FakeMachine, archivedAt: Long?) {
        for (name in listOf("chat", "two", "helper")) fake.archive(name, archivedAt != null)
        fake.change(fake.entity(archivedAt))
        settle()
    }

    private suspend fun TestScope.openShop(): FakeMachine =
        open(
            listOf(ask(1, "Build the shop"), say(2, "The cart is ready.")),
            threads = listOf(thread("pay", pay.second, "idle", "two")),
            others = mapOf("two" to listOf(ask(1, "Build the payment page"))),
        ) {
            features += START_ANEW
            features += RESTART_AGENT
            missions(entity(null))
            change(
                FakeMachine.session("helper").sessionData {
                    put("title", "Session helper")
                    put("lastActivity", now)
                    put("parent", "two")
                }
            )
        }

    private fun TestScope.openConversation(session: String) {
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", session))) }
        settle()
        loaded("conversation")
    }

    private fun FakeMachine.asked() = params("missions.archive")

    private fun count(matcher: SemanticsMatcher) =
        compose.onAllNodes(matcher).fetchSemanticsNodes().size

    @Test
    fun aBarTakesThePlaceOfTheMessageBoxAndBringsTheProjectBack() = runTest {
        val fake = openShop()
        openChat()
        tag("message").performTextReplacement("Half a thought")
        settle()
        listed(fake, now)
        tag("archived-bar").assertIsDisplayed()
        compose.onNode(archived).assertIsDisplayed()
        assertEquals(0, count(alone))
        gone("message")
        gone("unarchive")
        fake.answers("missions.archive") { JsonObject(emptyMap()) }
        go("bar-bring-back")
        val asked = fake.asked().single()
        assertEquals(JsonPrimitive(id("shop")), asked["id"])
        assertEquals(JsonPrimitive(false), asked["archived"])
        tag("archived-bar").assertExists()
        listed(fake, null)
        gone("archived-bar")
        tag("message").assertTextContains("Half a thought").assertIsNotFocused()
    }

    @Test
    fun theBarSaysWhyItFailedAndCanBePressedAgain() = runTest {
        val fake = openShop()
        openChat()
        listed(fake, now)
        fake.drop()
        settle()
        tag("bar-bring-back").assertIsNotEnabled()
        fake.connect()
        settle()
        fake.failNext("missions.archive", "too_many_sessions", "Too many sessions are open.")
        val reply = fake.hold("missions.archive")
        go("bar-bring-back")
        tag("bar-bring-back").assertIsNotEnabled()
        reply.complete(Unit)
        settle()
        compose
            .onNode(hasText("Too many sessions are open."))
            .assertIsDisplayed()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.LiveRegion,
                    LiveRegionMode.Polite,
                )
            )
        tag("bar-bring-back").assertIsEnabled()
        go("bar-bring-back")
        assertEquals(2, fake.asked().size)
        gone("archived-bar")
    }

    @Test
    fun aThreadAndItsSubagentShowTheSameBar() = runTest {
        val fake = openShop()
        listed(fake, now)
        for (session in listOf("two", "helper")) {
            openConversation(session)
            tag("archived-bar").assertIsDisplayed()
            assertEquals(0, count(alone))
            gone("message")
        }
        go("bar-bring-back")
        assertEquals(JsonPrimitive(id("shop")), fake.asked().single()["id"])
        assertEquals(emptyList<JsonObject>(), fake.params("sessions.archive"))
    }

    @Test
    fun aThreadThatIsArchivedAloneIsBroughtBackAlone() = runTest {
        val fake = openShop()
        openConversation("two")
        fake.archive("two")
        settle()
        gone("archived-bar")
        compose.onNode(alone).assertIsDisplayed()
        tag("message").assertExists()
        go("unarchive")
        assertEquals(0, count(alone))
        assertEquals(JsonPrimitive("two"), fake.params("sessions.archive").single()["session"])
        assertEquals(emptyList<JsonObject>(), fake.asked())
    }

    @Test
    fun theMenuOfAnArchivedProjectDoesNotStartTheAgentAnew() = runTest {
        val fake = openShop()
        openChat()
        go("menu-Session chat")
        tag("menu-anew").assertExists()
        tag("menu-restart-agent").assertIsEnabled()
        dismissSheet()
        settle()
        listed(fake, now)
        go("menu-Session chat")
        gone("menu-anew")
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Unarchive this project first.")
        tag("menu-copy-session-id").assertIsEnabled()
    }
}
