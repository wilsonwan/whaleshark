package io.github.wilsonwan.whaleshark

import android.provider.Settings
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ConversationHeaderTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun menu() = compose.onNodeWithContentDescription("Menu").performClick()

    @Test
    fun theMenuAsksTheSessionWriterOnlyOnTap() = runTest {
        val fake = openSuggestionMenu {
            agents = catalogue(capable().changed { put("canWriteTitles", true) })
            change(FakeMachine.settings("titleWriter" to JsonNull))
        }
        requestSuggestion(fake)
    }

    @Test
    fun theMenuChecksTheApiWriterAndAsksOnlyOnTap() = runTest {
        val fake = openSuggestionMenu { apiWriter("openai") }
        assertTrue(fake.params("titleApi.state").isNotEmpty())
        requestSuggestion(fake)
    }

    @Test
    fun theMenuHidesSuggestionsWhenAnthropicNeedsAKey() = runTest {
        val fake = openSuggestionMenu { apiWriter("anthropic") }
        assertTrue(fake.params("titleApi.state").isNotEmpty())
        tag("menu-Suggest a new name").assertDoesNotExist()
    }

    private suspend fun FakeMachine.apiWriter(kind: String) {
        val api = buildJsonObject {
            put("kind", kind)
            put("address", "https://models.example.com/v1")
            put("model", "swift")
        }
        change(FakeMachine.settings("titleWriter" to JsonPrimitive("api"), "titleApi" to api))
    }

    private suspend fun TestScope.openSuggestionMenu(
        writer: suspend FakeMachine.() -> Unit
    ): FakeMachine {
        val fake =
            open(1) {
                drop()
                features = listOf(SUGGEST_NAME)
                writer()
                connect()
                change(conversation().sessionData { put("title", "Before") })
                answers("sessions.suggestName") { buildJsonObject { put("title", "After") } }
            }
        menu()
        settle()
        tag("menu-Rename").assertExists()
        assertTrue(fake.params("sessions.suggestName").isEmpty())
        return fake
    }

    private fun TestScope.requestSuggestion(fake: FakeMachine) {
        tag("menu-Suggest a new name").performClick()
        settle()
        assertEquals(
            suggestName("s", "Before").params,
            fake.params("sessions.suggestName").single(),
        )
        assertEquals(RowAction.SUGGEST, sessions.rowActions.done?.action)
    }

    @Test
    fun theMenuHoldsTheRowActionsAndDetails() = runTest {
        val fake = open(0) { change(conversation()) }
        compose.onNodeWithText("Demo").assertExists()
        menu()
        for (label in
            listOf("Pin", "Rename", "Mark as unread", "Snooze", "Archive", "Details")) tag(
                "menu-$label"
            )
            .assertExists()
        tag("menu-Suggest a new name").assertDoesNotExist()
        tag("menu-Pin").performClick()
        settle()
        assertEquals(pinSession("s", true).params, fake.params("sessions.pin").single())
        menu()
        tag("menu-Unpin").assertExists()
        tag("menu-Rename").performClick()
        tag("session-title").performTextReplacement("Better title")
        tag("save-title").performClick()
        settle()
        assertEquals(
            renameSession("s", "Better title").params,
            fake.params("sessions.rename").single(),
        )
        menu()
        tag("menu-Snooze").performClick()
        tag("snooze-${Snooze.entries.first().name}").assertExists()
        tag("menu-back").performClick()
        tag("menu-Details").performClick()
        tag("details").assertExists()
    }

    @Test
    fun theDetailsSayTimesInTheClockOfThePhoneWithoutSeconds() = runTest {
        val setting = Settings.System.TIME_12_24
        val resolver = compose.activity.contentResolver
        val previous = Settings.System.getString(resolver, setting)
        val at = LocalDate.of(2026, 12, 2).atTime(13, 5, 6).atZone(ZoneId.systemDefault())
        try {
            Settings.System.putString(resolver, setting, "24")
            open(0) {
                change(
                    FakeMachine.session("s").sessionData {
                        put("lastActivity", at.toInstant().toEpochMilli())
                    }
                )
            }
            menu()
            tag("menu-Details").performClick()
            compose.onNodeWithText("2 Dec 2026, 13:05", substring = true).assertExists()
        } finally {
            Settings.System.putString(resolver, setting, previous)
        }
    }

    @Test
    fun aWorkingSessionCannotBeArchivedFromTheMenu() = runTest {
        open(0) { change(conversation(state = "working")) }
        menu()
        tag("menu-Pin").assertExists()
        tag("menu-Archive").assertDoesNotExist()
    }

    @Test
    fun withoutAConnectionTheActionsWait() = runTest {
        val fake = open(0) { change(conversation()) }
        fake.drop()
        settle()
        menu()
        compose
            .onNode(hasText("Not connected to test.") and hasAnyAncestor(openSheet))
            .assertExists()
        tag("menu-Details").assertIsEnabled()
        tag("menu-Pin").assertIsNotEnabled()
    }
}
