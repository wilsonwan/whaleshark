package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.isSpecified
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.NameableThread
import io.github.wilsonwan.whaleshark.protocol.NamedThread
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import java.io.File
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@Config(qualifiers = "w400dp-h900dp")
class NamedThreadsTest : ProjectChatFixture() {
    private val message
        get() = tag("message")

    private val minute = 60_000L

    private fun known(
        name: String,
        title: String,
        state: ThreadState = ThreadState.IDLE,
        minutesAgo: Int = 1,
        session: String? = name,
    ) =
        NamedByTitle(
            NameableThread(id(name), title),
            state,
            session,
            now - minutesAgo * minute,
        )

    private fun List<NamedByTitle>.labels(query: String) = rows(query, now).map { it.label }

    private fun List<NamedByTitle>.query(text: String) =
        wordIn(TextFieldValue(text, TextRange(text.length)))?.query

    @Test
    fun theBestTitlesComeFirstAndOfTheseTheLastActive() {
        val threads =
            listOf(
                known("a", "Instead of cups", minutesAgo = 1),
                known("b", "A teapot", minutesAgo = 2),
                known("c", "Tea poem", ThreadState.RESOLVED, minutesAgo = 4),
                known("d", "TEA for two", minutesAgo = 3),
                known("e", "Tea later", ThreadState.QUEUED, session = null),
                known("f", "Tea before", ThreadState.ARCHIVED),
            )
        assertEquals(
            listOf("TEA for two", "Tea poem", "A teapot", "Instead of cups"),
            threads.labels("tea"),
        )
        assertEquals(
            listOf("Instead of cups", "A teapot", "TEA for two", "Tea poem"),
            threads.labels(""),
        )
        assertEquals(emptyList<String>(), threads.labels("zebra"))
        val many = List(60) { known("t$it", "Thread $it", minutesAgo = it) }
        assertEquals(50, many.labels("").size)
    }

    @Test
    fun equalTitlesTellTheirAgeAndGoInWithTheirId() {
        val threads =
            listOf(
                known("new1", "Cups page", minutesAgo = 3),
                known("old1", "Cups page", ThreadState.RESOLVED, minutesAgo = 130),
                known("one1", "Tea poem", ThreadState.WORKING),
            )
        assertEquals(
            listOf(
                Triple("Tea poem", "@Tea poem ", "Working"),
                Triple("Cups page", "@Cups page (new1) ", "3m"),
                Triple("Cups page", "@Cups page (old1) ", "Resolved · 2h"),
            ),
            threads.rows("", now).map { Triple(it.label, it.insertion, it.about) },
        )
    }

    @Test
    fun theWordHasSpacesWhileATitleFitsAndEndsAfterAWholeName() {
        val threads = listOf(known("a", "Cups page"), known("b", "Cups page fixes"))
        assertEquals("cups pa", threads.query("Ask @cups pa"))
        assertEquals("cups ", threads.query("@cups "))
        for (text in
            listOf(
                "@Cups page ",
                "@Cups page fix",
                "@Cups page fix this",
                "@Cups page (aaaa) ",
                "@cups x",
                "@cups\npa",
                "@ cups",
                "me@cups pa",
                "@cups " + "a".repeat(100),
            )) assertNull(text, threads.query(text))
    }

    private suspend fun TestScope.openCups(
        timeline: List<JsonObject> = listOf(ask(1, "Hello")),
        parts: List<JsonObject> = cups,
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            open(
                timeline,
                listOf(
                    thread("cart", "Cups page", "working", "one"),
                    thread("pay", "Tea poem", "resolved", "two"),
                    thread("mail", "Milk", "suggested"),
                ),
                prepare = {
                    shop(parts = parts)
                    foundFiles = fileReply("src/tea.ts")
                    prepare()
                },
            )
        fake.change(member("two", "pay").sessionData { put("lastActivity", now - minute) })
        openChat()
        return fake
    }

    private val cups =
        listOf(
            part("cart", "Cups page", "working", session = "one"),
            part("pay", "Tea poem", "done", session = "two"),
            part("mail", "Milk", "next"),
        )

    private fun labels() =
        compose
            .onAllNodes(hasAnyAncestor(hasTestTag("suggestions")) and hasClickAction())
            .fetchSemanticsNodes()
            .map { node ->
                val spoken = node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
                val words = node.config.getOrNull(SemanticsProperties.Text).orEmpty()
                (spoken + words.map { it.text }).joinToString()
            }

    private fun words() = message.fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    @Test
    fun theThreadsStandAboveTheFilesAndAreHeardAsThreads() = runTest {
        openCups()
        message.performClick().performTextInput("@")
        settle()
        delay(200)
        settle()
        assertEquals(
            listOf("Thread, Cups page, Working", "Thread, Tea poem, Resolved", "tea.ts, src"),
            labels(),
        )
        tag("suggestions")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Threads and files")
            )
        tag("suggestion-0").assertHeightIsAtLeast(48.dp).assertIsSelected()
        message.performTextReplacement("Ask @tea po")
        settle()
        assertEquals(listOf("Thread, Tea poem, Resolved"), labels())
        tag("suggestion-0").performClick()
        assertEquals("Ask @Tea poem ", words())
        tag("suggestions").assertDoesNotExist()
    }

    @Test
    fun threadsAreThereBeforeTheFilesAndTheChosenRowStays() = runTest {
        val fake = openCups()
        val gate = fake.hold("files.find")
        message.performClick().performTextInput("@")
        settle()
        assertEquals(2, labels().size)
        tag("suggestions-loading").assertDoesNotExist()
        message.performKeyInput { pressKey(Key.DirectionDown) }
        tag("suggestion-1").assertIsSelected()
        gate.complete(Unit)
        settle()
        assertEquals(3, labels().size)
        tag("suggestion-1").assertIsSelected()
        message.performKeyInput { pressKey(Key.Tab) }
        assertEquals("@Tea poem ", words())
    }

    @Test
    fun oneLineSaysThatNothingFits() = runTest {
        openCups { foundFiles = fileReply() }
        message.performClick().performTextInput("@zebra")
        delay(200)
        settle()
        compose.onNodeWithText("Nothing fits.").assertExists()
    }

    @Test
    fun aProjectIsReadForThreadsThatTheListOfTheComputerLacks() = runTest {
        val fake = openCups(parts = cups + part("old", "Old saucers", "done", session = "gone"))
        val before = fake.reads()
        message.performClick().performTextInput("@")
        settle()
        assertEquals(before + 1, fake.reads())
        message.performTextReplacement("@Old saucers")
        settle()
        assertEquals(listOf("@Old saucers"), coloured())
    }

    @Test
    fun aSessionOutsideOfAProjectHasOnlyFiles() = runTest {
        open(others = mapOf("mine" to listOf(say(2, "Hello")))) {
            shop()
            foundFiles = fileReply("src/tea.ts")
        }
        go("session-mine")
        message.performClick().performTextInput("@")
        settle()
        assertEquals(1, labels().size)
        tag("suggestions")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Files"))
    }

    /** What has a colour of its own in the box. */
    private fun coloured(): List<String> {
        val layouts = mutableListOf<TextLayoutResult>()
        message.performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(layouts))
        }
        val text = layouts.single().layoutInput.text
        return text.spanStyles
            .filter { it.item.color.isSpecified }
            .map { text.substring(it.start, it.end) }
    }

    @Test
    fun aNameInTheBoxIsColouredWhileItIsWhole() = runTest {
        openCups()
        message.performClick().performTextInput("Ask @Tea poem and @Cups page. @Milk")
        settle()
        assertEquals(listOf("@Tea poem", "@Cups page", "@Milk"), coloured())
        message.performTextReplacement("Ask @Tea poe and `@Cups page`")
        settle()
        assertEquals(emptyList<String>(), coloured())
        assertEquals("Ask @Tea poe and `@Cups page`", words())
    }

    private fun texts() =
        compose
            .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text))
            .fetchSemanticsNodes()
            .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }

    private fun AnnotatedString.links() =
        getLinkAnnotations(0, length).map {
            text.substring(it.start, it.end) to it.item as LinkAnnotation.Clickable
        }

    private fun naming(text: String, vararg names: Pair<String, String>, seq: Int = 1) =
        ask(seq, text) {
            putJsonArray("names") {
                for ((name, words) in names) addJsonObject {
                    put("id", id(name))
                    put("name", words)
                }
            }
        }

    @Test
    fun aNameInASentMessageOpensItsThread() = runTest {
        val sent = "Ask @First cups and @Lost one, not `@First cups`"
        openCups(listOf(naming(sent, "cart" to "First cups", "gone" to "Lost one")))
        awaits { texts().any { it.links().isNotEmpty() } }
        val text = texts().single { it.links().isNotEmpty() }
        assertEquals("Ask First cups and @Lost one, not `@First cups`", text.written())
        val (words, link) = text.links().single()
        assertEquals("First cups", words)
        compose.runOnIdle { link.linkInteractionListener!!.onClick(link) }
        settle()
        compose.onNodeWithText("Session one").assertExists()
    }

    @Test
    fun withoutNamesOfTheServerAMessageIsPlain() = runTest {
        openCups(listOf(ask(1, "Ask @Cups page")))
        awaits { texts().any { it.text == "Ask @Cups page" } }
        assertTrue(texts().none { it.links().isNotEmpty() })
    }

    @Test
    fun onlyTheNamesOfKnownThreadsLoseTheirSign() {
        val names = listOf(NamedThread(id("a"), "Cups"), NamedThread(id("b"), "Cups page"))
        assertEquals("Cups page, @Cups", "@Cups page, @Cups".withNames(names, setOf(id("b"))).text)
        assertEquals("@Cups page, Cups", "@Cups page, @Cups".withNames(names, setOf(id("a"))).text)
        assertEquals("> @Cups", "> @Cups".withNames(names, setOf(id("a"))).text)
    }

    private fun TestScope.pictures(name: String) {
        val out = File("build/named-threads").apply { mkdirs() }
        fun shot(what: String) =
            out.resolve("$name-$what.png").outputStream().use {
                val image = compose.onRoot().captureToImage().asAndroidBitmap()
                assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        awaits { texts().any { it.links().isNotEmpty() } }
        settle()
        shot("sent")
        message.performClick().performTextInput("Also ask @Cups page and @")
        settle()
        shot("list")
        message.performTextReplacement("Also ask @Cups page and @te")
        settle()
        tag("suggestion-0").performClick()
        settle()
        shot("box")
        assertEquals("Also ask @Cups page and @Tea poem ", words())
    }

    private val conversation
        get() =
            listOf(
                ask(1, "Make a page with six cups, and a poem about tea."),
                say(2, "Both are ready."),
                naming(
                    "@Cups page make them blue. What did @Tea poem say about milk?",
                    "cart" to "Cups page",
                    "pay" to "Tea poem",
                    seq = 3,
                ),
            )

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun light() = runTest {
        openCups(conversation)
        pictures("light")
    }

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun dark() = runTest {
        openCups(conversation)
        pictures("dark")
    }

    @Test
    @Config(
        qualifiers = "w360dp-h640dp-xhdpi",
        fontScale = 2f,
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun large() = runTest {
        openCups(conversation)
        pictures("large")
        tag("message").assertIsDisplayed()
    }
}
