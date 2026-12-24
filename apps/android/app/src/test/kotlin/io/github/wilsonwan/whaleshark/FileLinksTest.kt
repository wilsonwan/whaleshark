package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.FILE_NAMES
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

    private suspend fun TestScope.answer(
        text: String,
        streaming: Boolean = false,
        setup: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val item = buildJsonObject {
            put("kind", "agent")
            put("id", "a1")
            put("seq", 1)
            put("rev", 1)
            put("time", 1)
            put("author", "fake")
            put("model", JsonNull)
            put("text", text)
            put("streaming", streaming)
        }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf("s1" to listOf(item)),
            )
        fake.setup()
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

    private fun FakeMachine.finds(vararg names: Pair<String, String>) {
        features = listOf(FILE_NAMES)
        locatedFiles += names
    }

    @Test
    fun aNameInPlainTextOpensTheFileAtItsLine() = runTest {
        val text = "I changed note.md:2, not none.md."
        val fake = answer(text) { finds("note.md" to "docs/note") }
        shows(text)
        settle()
        assertEquals(
            listOf("note.md", "none.md"),
            fake.params("files.locate").single().getValue("names").jsonArray.map {
                it.jsonPrimitive.content
            },
        )
        compose.onNodeWithText(text).performFirstLinkClick()
        settle()
        tag("file-title").assertTextEquals("docs/note")
        compose.onNodeWithText("second").assertExists()
    }

    @Test
    fun onlyNamesThatExistAreLinks() = runTest {
        val text = "Run `make` in Makefile, `Makefile` or `none.md`."
        val fake = answer(text) { finds("Makefile" to "Makefile") }
        settle()
        shows("Run make in Makefile, Makefile or none.md.")
        assertEquals(listOf("Makefile"), links())
        assertEquals(1, fake.params("files.locate").size)
    }

    @Test
    fun aLinkToAFileThatDoesNotExistKeepsItsPath() = runTest {
        answer("See [the note](docs/gone.md).") { finds() }
        settle()
        shows("See the note docs/gone.md.")
        assertEquals(emptyList<String>(), links())
    }

    @Test
    fun anOlderServerIsNotAsked() = runTest {
        val fake = answer("See docs/note.md.")
        settle()
        shows("See docs/note.md.")
        assertEquals(emptyList<String>(), links())
        assertEquals(0, fake.params("files.locate").size)
    }

    @Test
    fun namesBecomeLinksOnceTheAnswerIsWritten() = runTest {
        val fake = answer("See docs/note.md.", streaming = true) { finds() }
        settle()
        shows("See docs/note.md.")
        assertEquals(0, fake.params("files.locate").size)
    }

    private fun links(): List<String> =
        compose
            .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text))
            .fetchSemanticsNodes()
            .flatMap { it.config[SemanticsProperties.Text] }
            .flatMap { text ->
                text.getLinkAnnotations(0, text.length).map { text.substring(it.start, it.end) }
            }

    private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
}
