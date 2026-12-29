package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class StoppedByPauseTest : ConversationFixture() {
    private fun end(by: String?) = buildJsonObject {
        put("kind", "turn-end")
        put("id", "end")
        put("seq", 3)
        put("rev", 3)
        put("time", 2)
        put("outcome", "stopped")
        if (by != null) put("stoppedBy", by)
    }

    private suspend fun TestScope.stopped(by: String?) =
        open(3, { if (it == 3) end(by) else row(it) })

    @Test
    fun aTurnThatThePauseStoppedSaysSo() = runTest {
        stopped("pause")
        compose.onNodeWithText("Stopped by the pause").assertExists()
        compose.onNodeWithText("Stopped").assertDoesNotExist()
    }

    @Test
    fun aWordThatIsNotKnownReadsAsStopped() = runTest {
        stopped("something-new")
        compose.onNodeWithText("Stopped").assertExists()
    }

    @Test
    fun aMessageToAPausedProjectIsRefusedAndKept() = runTest {
        val fake = stopped("pause")
        val words = "This project is paused. Resume it to go on."
        fake.failNext("sessions.send", ErrorCodes.PROJECT_PAUSED, words)
        compose.onNodeWithTag("message").performTextInput("Go on with the basket")
        settle()
        compose.onNodeWithTag("send").performClick()
        settle()
        assertEquals(1, fake.params("sessions.send").size)
        compose.onNodeWithText(words, substring = true).assertExists()
        compose.onNodeWithTag("message").assertTextContains("Go on with the basket")
    }
}
