package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.LinkAnnotation
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ThreadLinksTest : ProjectChatFixture() {
    private fun link(name: String, words: String) = "[$words](thread:${id(name)})"

    private fun texts() =
        compose
            .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text))
            .fetchSemanticsNodes()
            .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }

    private fun links() =
        texts().flatMap { text ->
            text.getLinkAnnotations(0, text.length).map {
                text.substring(it.start, it.end) to it.item as LinkAnnotation.Clickable
            }
        }

    private fun assertNoAddress() =
        texts().forEach { assertFalse(it.text, "thread:" in it.text || id("cart") in it.text) }

    @Test
    fun aLinkOpensItsThreadWhereverItStands() = runTest {
        val answer =
            """
            # About ${link("cart", "the cart")}

            - First **${link("pay", "the page")}** and ${link("other", "another one")}

            | Thread | State |
            | --- | --- |
            | ${link("mail", "the mails")} | waits |
            """
                .trimIndent()
        open(listOf(ask(1, "How is it?"), say(2, answer)))
        openChat()
        awaits { links().isNotEmpty() }
        assertNoAddress()
        assertEquals(listOf("the cart", "the page"), links().map { it.first }.sorted())
        assertTrue(texts().any { "another one" in it.text })
        compose.runOnIdle {
            val (_, link) = links().first { it.first == "the page" }
            link.linkInteractionListener!!.onClick(link)
        }
        settle()
        compose.onNodeWithText("Session two").assertExists()
        systemBack()
        settle()
        tag("project-overview").assertExists()
    }

    @Test
    fun aLinkShowsTheSignOfAThreadThatWaits() = runTest {
        val fake = open(listOf(ask(1, "How is it?"), say(2, "See ${link("cart", "the cart")}.")))
        openChat()
        awaits { links().isNotEmpty() }
        val before = texts().first { "the cart" in it.text }
        fake.change(thread("cart", cart.second, "waiting", "one"))
        settle()
        assertEquals("the words stay", before, texts().first { "the cart" in it.text })
        assertEquals(1, links().size)
    }

    @Test
    fun outsideOfAProjectOnlyTheWordsAreShown() = runTest {
        open(others = mapOf("mine" to listOf(say(2, "See ${link("cart", "the cart")}."))))
        go("session-mine")
        awaits { texts().any { it.text == "See the cart." } }
        assertEquals(emptyList<Any>(), links())
    }

    @Test
    fun anAddressWithAnotherIdStaysAsItWas() = runTest {
        open(listOf(ask(1, "How is it?"), say(2, "See [the cart](thread:short).")))
        openChat()
        awaits { texts().any { it.text == "See the cart thread:short." } }
        assertEquals(emptyList<Any>(), links())
    }

    @Test
    fun halfALinkNeverShowsItsAddress() = runTest {
        val whole = "I started **${link("cart", "the cart")}** and more"
        val fake = open(listOf(ask(1, "How is it?")))
        openChat()
        val from = whole.indexOf("](")
        for ((rev, end) in (from..from + 34).withIndex()) {
            fake.publish(
                "chat",
                say(2, whole.take(end), streaming = true, rev = rev + 2),
            )
            settle()
            assertNoAddress()
        }
    }

    @Test
    fun theEndOfALinkThatStillArrivesIsAddedOnlyWhereItIsOne() {
        assertEquals(null, "See (thread:abc".withWholeLink())
        assertEquals(null, "See [it](https://example.org".withWholeLink())
        assertEquals(null, "See [it](thread:abc) now".withWholeLink())
        assertEquals("See [it](thread:${"_".repeat(22)})", "See [it](thr".withWholeLink())
        assertEquals("See [it](thread:${id("abc")})", "See [it](thread:abc".withWholeLink())
    }

    @Test
    fun theSignIsNotCopiedWithTheWordsAndNotReadAloud() = runTest {
        open(listOf(ask(1, "How is it?"), say(2, "${link("cart", "Cart")} is done")))
        openChat()
        awaits { links().isNotEmpty() }
        compose.onNode(hasText("Cart is done", substring = true)).performTouchInput {
            down(Offset(75f, centerY))
            advanceEventTime(1000)
            for (x in listOf(60f, 40f, 20f, 2f)) moveTo(Offset(x, centerY), 100)
            up()
        }
        awaits {
            compose.onAllNodesWithTag("selection-bar").fetchSemanticsNodes().isNotEmpty()
        }
        tag("copy-selection").performClick()
        settle()
        assertEquals("Cart is done", copied())
        val spoken = spokenParts(parseMarkdown("See ${link("cart", "the cart")}."), true)
        assertEquals(listOf("See the cart."), spoken)
    }

    private fun copied() =
        compose.activity
            .getSystemService(ClipboardManager::class.java)
            .primaryClip!!
            .getItemAt(0)
            .text
            .toString()

    @Test
    fun theCopiedAnswerIsWhatTheAgentWrote() = runTest {
        val answer = "See ${link("cart", "the cart")}."
        open(listOf(ask(1, "How is it?"), say(2, answer)))
        openChat()
        go("copy-answer")
        assertEquals(answer, copied())
    }
}
