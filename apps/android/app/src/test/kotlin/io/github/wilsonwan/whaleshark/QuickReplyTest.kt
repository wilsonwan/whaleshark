package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import io.github.wilsonwan.whaleshark.protocol.QUICK_REPLIES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@Config(qualifiers = "w400dp-h900dp")
class QuickReplyTest : ProjectChatFixture() {
    private val before = "Quick reply · "

    private fun link(name: String, words: String) = "[$words](thread:${id(name)})"

    private val reply: AnnotatedString
        get() =
            compose
                .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text))
                .fetchSemanticsNodes()
                .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }
                .single { it.text.startsWith(before) }

    private val words
        get() = reply.written().removePrefix(before)

    private val links
        get() =
            reply.getLinkAnnotations(0, reply.length).map {
                reply.substring(it.start, it.end) to it.item as LinkAnnotation.Clickable
            }

    private suspend fun TestScope.openWith(text: String): FakeMachine {
        val fake =
            open(listOf(ask(1, "How is it?"))) {
                shop()
                features = features + QUICK_REPLIES
            }
        openChat()
        fake.says(text)
        settle()
        return fake
    }

    private suspend fun FakeMachine.says(text: String, complete: Boolean = true) =
        quickReply("chat", "u1", text, complete)

    @Test
    fun aNameInItOpensTheThread() = runTest {
        openWith("${link("cart", "Price list")} is done")
        awaits { links.isNotEmpty() }
        assertEquals("Price list is done", words)
        val (name, link) = links.single()
        assertEquals("Price list", name)
        compose.runOnIdle { link.linkInteractionListener!!.onClick(link) }
        settle()
        compose.onNodeWithText("Session one").assertExists()
    }

    @Test
    fun severalLinksReadAsASentence() = runTest {
        openWith(
            "${link("cart", "Price list")}, ${link("pay", "Order form")} and " +
                "${link("cart", "the list again")} work.\n**All** of [it](https://example.com)."
        )
        awaits { links.size == 3 }
        assertEquals(
            "Price list, Order form and the list again work.\n" +
                "**All** of [it](https://example.com).",
            words,
        )
        assertEquals(listOf("Price list", "Order form", "the list again"), links.map { it.first })
        assertFalse(reply.text, "thread:" in reply.text || id("cart") in reply.text)
    }

    @Test
    fun aNameKeepsItsBracketsAndHiddenCharactersAreMarked() = runTest {
        val old = link("cart", """Old \[one\] \\ two""")
        openWith("See $old and ${link("pay", "New [one]")}\u202e")
        awaits { links.size == 2 }
        assertEquals(listOf("""Old [one] \ two""", "New [one]"), links.map { it.first })
        assertEquals("""See Old [one] \ two and New [one]${hiddenMark('\u202e')}""", words)
    }

    @Test
    fun aThreadThatTheProjectDoesNotHaveIsPlainWords() = runTest {
        openWith("${link("other", "Lost one")}, [Short](thread:cart) and [Empty](thread:) wait")
        awaits { words == "Lost one, Short and Empty wait" }
        assertEquals(emptyList<Any>(), links)
        assertEquals(words, reply.text.removePrefix(before))
    }

    @Test
    fun itsAddressIsNeverShownWhileItArrives() = runTest {
        val old = link("cart", """Old \] list""")
        val whole = "See $old.\n[Order form](thread:not.an-id-at-all-but-long)"
        val fake = openWith("See")
        for (end in 1..whole.length) {
            fake.says(whole.take(end), complete = false)
            settle()
            val shown = reply.text
            assertFalse(shown, Regex("""thread:|]\(t|${id("cart").take(4)}|not\.""") in shown)
        }
        assertEquals("See Old ] list.\nOrder form", words)
        assertEquals(listOf("Old ] list"), links.map { it.first })
        fake.says("Done: [Price list](thr", complete = false)
        settle()
        assertEquals("Done: Price list", words)
        assertEquals(emptyList<Any>(), links)
        assertEquals(words, reply.text.removePrefix(before))
    }

    @Test
    fun onlyTheAddressOfAThreadIsLeftOut() = runTest {
        val fake = openWith("See [Price list](thread:cart")
        assertEquals("See Price list", words)
        for (text in listOf("The list](thr", "[a page](https://exam", "[a page](")) {
            fake.says(text, complete = false)
            settle()
            assertEquals(text, words)
        }
        fake.says("It is rows[i](t")
        settle()
        assertEquals("It is rows[i](t", words)
    }

    @Test
    fun outsideOfAProjectOnlyTheNamesAreShown() = runTest {
        val fake =
            open(others = mapOf("mine" to listOf(ask(1, "How is it?")))) {
                shop()
                features = features + QUICK_REPLIES
            }
        go("session-mine")
        fake.quickReply("mine", "u1", "${link("cart", "Price list")} is done", true)
        settle()
        assertEquals("Price list is done", words)
        assertEquals(emptyList<Any>(), links)
    }

    private suspend fun TestScope.picture(name: String) {
        openWith(
            "${link("cart", "Price list")} is done, ${link("pay", "Order form")} waits for you " +
                "and ${link("other", "Mails")} comes next."
        )
        awaits { links.size == 2 }
        settle()
        val image = compose.onRoot().captureToImage().asAndroidBitmap()
        File("build/quick-reply")
            .apply { mkdirs() }
            .resolve("$name.png")
            .outputStream()
            .use {
                assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
    }

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun light() = runTest { picture("light") }

    @Test
    @Config(
        qualifiers = "w360dp-h640dp-night-xhdpi",
        fontScale = 2f,
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun largeAndDark() = runTest { picture("large-dark") }
}
