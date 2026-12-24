package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test
import org.robolectric.annotation.Config

@Config(shadows = [ConversationClock::class])
class FileLinksTest : ShellFixture(ConversationClock.rule()) {
    private fun TestScope.settle() =
        repeat(6) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }

    private suspend fun TestScope.answer(text: String): FakeMachine {
        val item = buildJsonObject {
            put("kind", "agent")
            put("id", "a1")
            put("seq", 1)
            put("rev", 1)
            put("time", 1)
            put("author", "fake")
            put("model", JsonNull)
            put("text", text)
            put("streaming", false)
        }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf("s1" to listOf(item)),
            )
        openList(fake)
        tap("session-s1")
        settle()
        return fake
    }

    private fun shows(text: String) = compose.awaitNodes(hasText(text))

    @Test
    fun aFileInAnAnswerStandsOnceAndOpensAtItsLine() = runTest {
        val fake = answer("See [the note](docs/note:2).")
        shows("See the note.")
        compose.onNodeWithText("See the note.").performFirstLinkClick()
        settle()
        tag("file-title").assertTextEquals("docs/note")
        compose.onNodeWithText("second").assertExists()
        assertEquals("docs/note", fake.params("files.read").first().string("path"))
        assertEquals(0, fake.params("files.list").size)
        tap("back")
        settle()
        tag("files").assertDoesNotExist()
        compose.onNodeWithText("See the note.").assertExists()
    }

    @Test
    fun aWholePathInsideTheProjectOpensFromItsFolder() = runTest {
        val fake = answer("See [the note](/demo/docs/note).")
        shows("See the note.")
        compose.onNodeWithText("See the note.").performFirstLinkClick()
        settle()
        assertEquals("docs/note", fake.params("files.read").first().string("path"))
    }

    @Test
    fun aFileOutsideTheProjectKeepsItsPath() = runTest {
        answer("See [the note](/etc/note).")
        shows("See the note /etc/note.")
    }

    private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
}
