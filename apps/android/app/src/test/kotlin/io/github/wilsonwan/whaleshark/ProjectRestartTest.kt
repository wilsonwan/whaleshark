package io.github.wilsonwan.whaleshark

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import io.github.wilsonwan.whaleshark.protocol.MISSION_RESTART
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@Config(qualifiers = "w400dp-h900dp")
class ProjectRestartTest : ProjectChatFixture() {
    private val restart = "missions.restartCoordinator"
    private val line = "restart-coordinator"
    private val reason = "Its program is not there."
    private var isNew = true

    private fun FakeMachine.shopWith(
        vararg more: Pair<String, JsonElement>,
        chat: String? = "chat",
        parts: List<JsonObject> = emptyList(),
    ): JsonObject {
        val entity = missions.add("shop", "New shop", session = chat, parts = parts)
        val data = entity.getValue("data").jsonObject + more
        return JsonObject(entity + ("data" to JsonObject(data)))
    }

    private suspend fun FakeMachine.falls(since: Long?) =
        change(shopWith("silentSince" to JsonPrimitive(since)))

    private suspend fun TestScope.openShop(
        vararg more: Pair<String, JsonElement>,
        chat: JsonObject = member("chat", state = "working"),
    ): FakeMachine =
        open(listOf(ask(1, "Look at the basket")), threads = emptyList(), chat = chat) {
                missions(shopWith(*more))
                if (isNew) features += MISSION_RESTART
            }
            .also { settle() }

    private suspend fun TestScope.silent(since: Long = now): FakeMachine =
        openShop("silentSince" to JsonPrimitive(since)).also {
            openChat()
            settle()
        }

    private fun clockOf(at: Long) =
        android.text.format.DateFormat.getTimeFormat(compose.activity).format(Date(at))

    private fun FakeMachine.restarts() = params(restart).size

    private fun TestScope.menu() {
        go("project-overview", "menu-New shop")
        tag("project-restart").assertExists()
    }

    @Test
    fun theLineComesWithTheSilenceAndGoesWithTheNextSign() = runTest {
        val fake = openShop("silentSince" to JsonNull)
        openChat()
        gone(line)
        fake.falls(now)
        settle()
        val words = "No sign of the coordinator since ${clockOf(now)}."
        compose
            .onNodeWithText(words)
            .assertIsDisplayed()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.LiveRegion,
                    LiveRegionMode.Polite,
                )
            )
        assertTrue(top(line) < top("message"))
        tag(line).assertTextEquals("Restart").assertIsEnabled()
        tag("message").performTextInput("Are you there?")
        settle()
        tag("message").assertTextContains("Are you there?")
        fake.falls(null)
        settle()
        gone(line)
        assertEquals(0, fake.restarts())
    }

    @Test
    @Config(qualifiers = "fr-rFR-w400dp-h900dp")
    fun aTimeOfAnotherDayHasItsDateInThePhonesLocale() = runTest {
        val before = now - 3 * 24 * 3_600_000L
        silent(before)
        val date = DateFormat.getDateInstance(DateFormat.MEDIUM, Locale.FRANCE).format(Date(before))
        compose
            .onNodeWithText("No sign of the coordinator since $date ${clockOf(before)}.")
            .assertIsDisplayed()
    }

    @Test
    fun aPressRestartsAtOnceAndTheLineGoesWhenItWorked() = runTest {
        val fake = silent()
        val gate = fake.hold(restart)
        go(line)
        tag("confirm").assertDoesNotExist()
        assertEquals(buildJsonObject { put("id", id("shop")) }, fake.params(restart).single())
        compose.onNodeWithText("Restarting\u2026").assertIsDisplayed()
        tag(line).assertIsNotEnabled()
        fake.falls(null)
        settle()
        compose.onNodeWithText("Restarting\u2026").assertIsDisplayed()
        gate.complete(Unit)
        settle()
        gone(line)
        assertEquals(1, fake.restarts())
    }

    @Test
    fun aFailureStaysWithItsReasonUntilItWorks() = runTest {
        val fake = silent()
        fake.failNext(restart, "agent_unavailable", reason)
        go(line)
        fake.falls(null)
        settle()
        compose.onNodeWithText(reason).assertIsDisplayed()
        tag(line).assertTextEquals("Try again")
        go(line)
        gone(line)
        assertEquals(2, fake.restarts())
    }

    @Test
    fun aFailureGoesWhenThePersonLeavesTheChat() = runTest {
        val fake = silent()
        fake.failNext(restart, "agent_unavailable", reason)
        go(line)
        fake.falls(null)
        settle()
        compose.onNodeWithText(reason).assertExists()
        systemBack()
        settle()
        go("project-${id("shop")}")
        gone(line)
    }

    @Test
    fun theLineIsOffWithoutAConnection() = runTest {
        val fake = silent()
        fake.drop()
        settle()
        tag(line).assertIsNotEnabled()
        assertEquals(0, fake.restarts())
    }

    @Test
    fun theChatOfAThreadHasNoLine() = runTest {
        val pay = listOf(part("pay", pay.second, "working", session = "two"))
        open(chat = member("chat", state = "working")) {
            missions(shopWith("silentSince" to JsonPrimitive(now), parts = pay))
            features += MISSION_RESTART
        }
        openChat()
        tag(line).assertExists()
        go("project-overview", "thread-${id("pay")}")
        loaded("message")
        gone(line)
    }

    @Test
    fun theMenuAsksFirstAndSaysWhenItIsBack() = runTest {
        val fake = openShop()
        openChat()
        menu()
        go("project-restart")
        compose.onNodeWithText("Restart the coordinator?").assertIsDisplayed()
        compose.onNodeWithText("Threads keep working.", substring = true).assertIsDisplayed()
        tag("confirm").assertIsFocused().performKeyInput { pressKey(Key.Escape) }
        settle()
        gone("confirm")
        assertEquals(0, fake.restarts())
        go("menu-New shop", "project-restart")
        go("cancel")
        assertEquals(0, fake.restarts())

        val gate = fake.hold(restart)
        go("menu-New shop", "project-restart", "confirm")
        assertEquals(1, fake.restarts())
        compose.onNodeWithText("Restarting the coordinator\u2026").assertIsDisplayed()
        gate.complete(Unit)
        settle()
        compose.onNodeWithText("Restarted").assertIsDisplayed()
        testScheduler.advanceTimeBy(5_001)
        settle()
        gone("restart-note")
    }

    @Test
    fun aFailureFromTheMenuStandsWhereItsOthersDo() = runTest {
        val fake = openShop()
        openChat()
        menu()
        fake.failNext(restart, "agent_unavailable", reason)
        go("project-restart", "confirm")
        compose
            .onNodeWithText("Could not restart the coordinator of \u201cNew shop\u201d. $reason")
            .assertIsDisplayed()
        gone("restart-note")
        systemBack()
        settle()
        gone(line)
    }

    @Test
    fun aRestartGoesOnWhenThePageCloses() = runTest {
        val fake = openShop()
        openChat()
        menu()
        val gate = fake.hold(restart)
        go("project-restart", "confirm")
        systemBack()
        settle()
        gate.complete(Unit)
        settle()
        go("project-overview")
        compose.onNodeWithText("Restarted").assertExists()
    }

    @Test
    fun theEntryIsOffWhileItRestarts() = runTest {
        val fake = openShop()
        openChat()
        menu()
        val gate = fake.hold(restart)
        go("project-restart", "confirm", "menu-New shop")
        tag("project-restart").assertIsNotEnabled().assertTextContains("Restarting\u2026")
        gate.complete(Unit)
        settle()
        tag("project-restart").assertIsEnabled()
        assertEquals(1, fake.restarts())
    }

    @Test
    fun aPausedProjectCannotRestart() = runTest {
        openShop("pausedAt" to JsonPrimitive(now))
        openChat()
        menu()
        tag("project-restart").assertIsNotEnabled().assertTextContains("This project is paused.")
    }

    @Test
    fun withoutAConnectionTheEntryIsOff() = runTest {
        val fake = openShop()
        openChat()
        go("project-overview")
        fake.drop()
        settle()
        go("menu-New shop")
        tag("project-restart").assertIsNotEnabled().assertTextContains("Not connected")
    }

    @Test
    fun anArchivedProjectCannotRestart() = runTest {
        val fake = openShop()
        openChat()
        go("project-overview")
        fake.change(fake.shopWith("archivedAt" to JsonPrimitive(now)))
        settle()
        go("menu-New shop")
        tag("project-archive").assertExists()
        tag("project-restart").assertIsNotEnabled().assertTextContains("This project is archived.")
    }

    @Test
    fun anOlderServerHasNoEntryAndNoLine() = runTest {
        isNew = false
        openShop()
        openChat()
        gone(line)
        go("project-overview", "menu-New shop")
        tag("project-archive").assertExists()
        gone("project-restart")
    }

    private fun assertWhole(words: String) {
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(words, substring = true).assertIsDisplayed().performSemanticsAction(
            SemanticsActions.GetTextLayoutResult
        ) {
            check(it(layouts))
        }
        assertFalse(layouts.single().hasVisualOverflow)
        tag(line).assertIsDisplayed()
        tag("message").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp", fontScale = 2f)
    fun theLineIsWholeOnASmallPhoneWithLargeText() = runTest {
        val fake = silent()
        val long = "The program of the agent did not start. Check that it is on this computer."
        fake.failNext(restart, "agent_unavailable", long)
        assertWhole("No sign of the coordinator")
        go(line)
        assertWhole(long)
    }
}
