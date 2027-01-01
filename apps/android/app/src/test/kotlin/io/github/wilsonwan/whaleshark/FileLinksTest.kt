package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.FILE_NAMES
import io.github.wilsonwan.whaleshark.protocol.FILE_VIEWS
import io.github.wilsonwan.whaleshark.protocol.LINKED_FILE_READ
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test
import org.robolectric.annotation.Config

@Config(shadows = [ConversationClock::class, PageCalls::class])
class FileLinksTest : ShellFixture(ConversationClock.rule()) {
    private fun TestScope.settle() =
        repeat(6) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }

    private suspend fun TestScope.answer(
        text: String,
        streaming: Boolean = false,
        before: String? = null,
        setup: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        fun part(index: Int, body: String) = buildJsonObject {
            put("kind", "agent")
            put("id", "a$index")
            put("seq", index)
            put("rev", 1)
            put("time", 1)
            put("author", "fake")
            put("model", JsonNull)
            put("text", body)
            put("streaming", streaming)
        }
        val items =
            if (before == null) listOf(part(1, text)) else listOf(part(1, before), part(2, text))
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf("s1" to items),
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
        val fake = answer("See [the note](/etc/note).")
        shows("See the note /etc/note.")
        assertEquals(emptyList<String>(), links())
        assertEquals(0, fake.params("files.readLinked").size)
    }

    @Test
    fun aLinkedLineUsesItsOwnItemAndBackKeepsTheConversation() = runTest {
        val text = "Read [summary](/reports/a/summary.md#L2)."
        val fake =
            answer(text, before = "Done.\n\n") {
                features = listOf(FILE_NAMES, FILE_VIEWS, LINKED_FILE_READ)
                answers("files.readLinked") { files.page("first\nsecond\n") }
            }
        val shown = "Read summary /reports/a/summary.md#L2."
        shows(shown)
        assertEquals(0, fake.params("files.readLinked").size)
        assertEquals(0, fake.params("files.locate").size)
        compose.onNodeWithText(shown).performFirstLinkClick()
        settle()
        shows("Read only · Outside the session folder")
        tag("file-title").assertTextEquals("/reports/a/summary.md")
        tag("line-2").assertIsDisplayed()
        compose.onNodeWithText("second").assertExists()
        val asked = fake.params("files.readLinked").single()
        assertEquals("a2", asked.string("item"))
        assertEquals("s1", asked.string("session"))
        assertEquals("/reports/a/summary.md", asked.string("path"))
        assertEquals(0, fake.params("files.list").size)
        tap("back")
        settle()
        tag("files").assertDoesNotExist()
        shows(shown)
    }

    @Test
    fun aMissingOutsideFileKeepsItsPathAndCanBeRetried() = runTest {
        val text = "See /reports/one.txt:2."
        val fake =
            answer(text) {
                features = listOf(LINKED_FILE_READ)
                answers("files.readLinked") { files.page("first\nsecond\n") }
                failNext("files.readLinked", "not_found", "No report here")
            }
        shows(text)
        compose.onNodeWithText(text).performFirstLinkClick()
        settle()
        tag("file-title").assertTextEquals("/reports/one.txt")
        shows("Read only · Outside the session folder")
        shows("No report here")
        tap("files-retry")
        settle()
        tag("line-2").assertIsDisplayed()
        assertEquals(2, fake.params("files.readLinked").size)
    }

    @Test
    fun anInlineReportDoesNotOpenItsNeighbour() = runTest {
        provider()
        PageCalls.reset()
        val html = "<img src='near.png'><script>run()</script>"
        val fake =
            answer("See `/reports/index.html`.") {
                features = listOf(LINKED_FILE_READ, FILE_VIEWS)
                answers("files.readLinked") { files.page(html, size = html.length.toLong()) }
            }
        val text = "See /reports/index.html."
        shows(text)
        compose.onNodeWithText(text).performFirstLinkClick()
        settle()
        tag("file-page").assertExists()
        val view = compose.activity.window.decorView.webViews().single()
        assertEquals(false, view.settings.javaScriptEnabled)
        assertEquals(403, view.request("file:///reports/near.png", false)!!.statusCode)
        assertEquals("/reports/index.html", fake.params("files.readLinked").single().string("path"))
        assertEquals(0, fake.params("images.read").size)
        assertEquals(0, fake.params("files.read").size)
    }

    private fun FakeMachine.finds(vararg names: Pair<String, String>) {
        features = listOf(FILE_NAMES)
        locatedFiles += names
    }

    @Test
    fun aDroppedLinkCanStillNameAFileInTheSessionFolder() = runTest {
        val text =
            "[docs/note:2](#L2) [docs/note](vscode://file/demo/docs/note:2) " +
                "[`docs/note`](sandbox:/docs/note) [/demo/docs/note]() " +
                "[/reports/a.md](#x)"
        val fake =
            answer(text) {
                features = listOf(FILE_NAMES, LINKED_FILE_READ)
                locatedFiles["docs/note"] = "docs/note"
                locatedFiles["/demo/docs/note"] = "docs/note"
            }
        compose.awaitNodes(hasText("docs/note:2", substring = true))
        settle()
        assertEquals(
            listOf("/demo/docs/note", "docs/note", "docs/note", "docs/note:2"),
            links().sorted(),
        )
        compose.onNodeWithText("docs/note:2", substring = true).performFirstLinkClick()
        settle()
        tag("line-2").assertIsDisplayed()
        assertEquals("docs/note", fake.params("files.read").first().string("path"))
        assertEquals(0, fake.params("files.readLinked").size)
    }

    @Test
    fun anOutsidePathIsOnlyLinkedWhereItStandsOutsideTheCaption() = runTest {
        answer("[/reports/a.md](#x) and /reports/a.md") { features = listOf(LINKED_FILE_READ) }
        shows("/reports/a.md #x and /reports/a.md")
        assertEquals(listOf("/reports/a.md"), links())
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

    private suspend fun TestScope.checkLookup(first: String, final: String? = null) {
        val fake = FakeMachine(backgroundScope)
        fake.finds()
        fake.connect()
        val worker = StandardTestDispatcher(testScheduler)
        val machine = MachineSessions(fake, "office", app.scope, MutableStateFlow(null), worker)
        val folder = SessionFolder("/demo", { NamedFiles(machine, "s1") }) {}
        val cache = MarkdownCache(worker = worker)
        val source = mutableStateOf(MarkdownSource("a", listOf("a" to 1L), first, final != null))
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    CompositionLocalProvider(LocalSessionFolder provides folder) {
                        Markdown(source.value, cache) {}
                    }
                }
            }
        }
        settle()
        if (final != null) {
            shows(first)
            source.value = MarkdownSource("a", listOf("a" to 2L), final, false)
            settle()
        }
        machine.cancel()
        assertEquals(
            listOf(listOf("index.ts", "src/orders/index.ts")),
            fake.params("files.locate").map { call ->
                call.getValue("names").jsonArray.map { it.jsonPrimitive.content }
            },
        )
    }

    @Test
    fun lookupIncludesBothParagraphs() = runTest {
        checkLookup("See index.ts.\n\nIn src/orders/index.ts.")
    }

    @Test
    fun lookupIncludesTheFinalUpdate() = runTest {
        checkLookup("See index.ts.", "See index.ts in src/orders/index.ts.")
    }

    @Test
    fun aShortNameUsesThePathInItsOwnAnswer() = runTest {
        val pay = "src/pay/index.ts"
        val orders = "src/orders/index.ts"
        val fake =
            answer("First index.ts in $pay.") {
                finds(pay to pay, orders to orders, "index.ts" to pay)
            }
        settle()
        shows("First index.ts in $pay.")
        fake.locatedFiles["index.ts"] = orders
        fake.write("s1", "Next index.ts in $orders.")
        settle()
        shows("Next index.ts in $orders.")
        compose.onNodeWithText("Next index.ts in $orders.").performFirstLinkClick()
        settle()
        assertEquals(orders, fake.params("files.read").last().string("path"))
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
