package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ConversationHeaderTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun menu() = compose.onNodeWithContentDescription("Menu").performClick()

    @Test
    fun theMenuHoldsTheRowActionsAndDetails() = runTest {
        val fake = open(0) { change(conversation()) }
        compose.onNodeWithText("test · ", substring = true).assertExists()
        menu()
        for (label in
            listOf("Pin", "Rename", "Mark as unread", "Snooze", "Archive", "Details")) tag(
                "menu-$label"
            )
            .assertExists()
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
        tag("cancel-row").performClick()
        menu()
        tag("menu-Details").performClick()
        tag("details").assertExists()
    }

    @Test
    fun aWorkingSessionCannotBeArchivedFromTheMenu() = runTest {
        open(0) { change(conversation(state = "working")) }
        menu()
        tag("menu-Pin").assertExists()
        tag("menu-Archive").assertDoesNotExist()
    }

    @Test
    fun withoutAConnectionOnlyDetailsRemain() = runTest {
        val fake = open(0) { change(conversation()) }
        fake.drop()
        settle()
        menu()
        tag("menu-Details").assertExists()
        tag("menu-Pin").assertDoesNotExist()
    }
}
