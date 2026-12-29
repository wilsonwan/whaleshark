package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextDecoration
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

private fun full(name: String) = name.padEnd(22, '_')

private fun link(name: String) = "[The $name](thread:${full(name)})"

class ThreadOfEntryTest {
    private fun about(text: String) = runBlocking {
        parseMarkdown(text)
    }
        .filterIsInstance<MarkdownBlock.Indented>()
        .map {
            it.thread()?.trimEnd('_')
        }

    private fun check(text: String, vararg threads: String?) =
        assertEquals(text, threads.toList(), about(text))

    @Test
    fun anEntryIsAboutTheOneThreadThatItBeginsWith() {
        check("- ${link("till")} is ready.\n- ${link("shelf")}", "till", "shelf")
        check("- **Done:** ${link("till")}\n- **Two** \u2014 ${link("shelf")}", "till", "shelf")
        check("1. **${link("till")}**: ready", "till")
        check("- [x] ${link("till")}\n- [ ] ${link("shelf")}", "till", "shelf")
        check("- ${link("till")}, see ${link("till")}", "till")
    }

    @Test
    fun anEntryThatNamesAnotherThreadOrBeginsWithAWordIsNot() {
        check("- ${link("till")} after ${link("shelf")}", null)
        check("- ${link("till")}\n\n  > ${link("shelf")}", null)
        check("- See ${link("till")}", null)
        check("- **Next** comes ${link("till")}", null)
        check("- **Next ${link("till")}**", null)
        check("- : ${link("till")}", null)
        check("- Nothing", null)
    }

    @Test
    fun entriesInsideAreJudgedByThemselves() {
        check("- ${link("till")}\n  - ${link("shelf")}", "till")
        check("- Shop\n  - ${link("shelf")}", null)
        val outer = runBlocking {
            parseMarkdown("- ${link("till")}\n  - ${link("shelf")}").single()
        }
        val inner = (outer as MarkdownBlock.Indented).body.last() as MarkdownBlock.Indented
        assertEquals(full("shelf"), inner.thread())
    }

    @Test fun aQuotationIsNoEntry() = check("> ${link("till")}", null)
}

@Config(qualifiers = "w400dp-h900dp")
class ThreadEntryTest : ProjectChatFixture() {
    private fun link(name: String, words: String) = "[$words](thread:${id(name)})"

    private val summary =
        """
        Two things:

        - ${link("cart", "The cart")} takes vouchers.
        - ${link("pay", "The page")} waits for the texts.
        """
            .trimIndent()

    private fun entry(words: String) =
        compose.onAllNodes(hasText(words, substring = true)).onFirst()

    private fun struck(words: String): Boolean {
        val found = mutableListOf<TextLayoutResult>()
        entry(words).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            check(it(found))
        }
        val line = found.single().layoutInput.style.textDecoration
        return line?.contains(TextDecoration.LineThrough) == true
    }

    private fun state(words: String) =
        entry(words).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)

    private fun TestScope.shown() = awaits {
        compose
            .onAllNodes(hasText("takes vouchers", substring = true))
            .fetchSemanticsNodes()
            .isNotEmpty()
    }

    @Test
    fun anEntryAboutAResolvedThreadIsStruckUntilItIsOpenAgain() = runTest {
        val fake = open(listOf(ask(1, "How is it?"), say(2, summary)))
        openChat()
        shown()
        assertFalse(struck("takes vouchers"))
        assertNull(state("takes vouchers"))
        val words = entry("takes vouchers").fetchSemanticsNode().config[SemanticsProperties.Text]
        fake.change(thread("cart", cart.second, "resolved", "one"))
        settle()
        assertTrue(struck("takes vouchers"))
        assertEquals("Resolved", state("takes vouchers"))
        assertFalse(struck("waits for the texts"))
        assertFalse(struck("Two things"))
        assertEquals(
            "the words stay",
            words.map { it.text },
            entry("takes vouchers").fetchSemanticsNode().config[SemanticsProperties.Text].map {
                it.text
            },
        )
        fake.change(thread("cart", cart.second, "idle", "one"))
        settle()
        assertFalse(struck("takes vouchers"))
        assertNull(state("takes vouchers"))
    }

    @Test
    fun aStruckEntryIsCopiedWithoutTheLineAndItsLinkStillOpens() = runTest {
        open(
            listOf(ask(1, "How is it?"), say(2, summary)),
            listOf(
                thread("cart", cart.second, "resolved", "one"),
                thread("pay", pay.second, "idle", "two"),
            ),
        )
        openChat()
        shown()
        assertTrue(struck("takes vouchers"))
        entry("takes vouchers").performTouchInput { longClick() }
        awaits {
            compose.onAllNodesWithTag("selection-bar").fetchSemanticsNodes().isNotEmpty()
        }
        tag("copy-selection").performClick()
        settle()
        val clipboard = compose.activity.getSystemService(ClipboardManager::class.java)
        val copied = clipboard.primaryClip!!.getItemAt(0).text.toString()
        assertTrue(copied, copied.isNotBlank() && copied in "The cart takes vouchers.")
        val text = entry("takes vouchers").fetchSemanticsNode().config[SemanticsProperties.Text]
        val opens = text.single().getLinkAnnotations(0, text.single().length).first()
        compose.runOnIdle {
            val link = opens.item as LinkAnnotation.Clickable
            link.linkInteractionListener!!.onClick(link)
        }
        settle()
        compose.onNodeWithText("Session one").assertExists()
    }
}
