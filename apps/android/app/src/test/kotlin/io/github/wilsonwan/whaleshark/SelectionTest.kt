package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class SelectionTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun said(seq: Int, text: String) = buildJsonObject {
        put("kind", "agent")
        put("id", "a$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", 1)
        put("author", "Agent")
        put("model", JsonNull)
        put("streaming", false)
        put("text", text)
    }

    private fun copied() =
        compose.activity
            .getSystemService(ClipboardManager::class.java)
            .primaryClip
            ?.getItemAt(0)
            ?.text
            ?.toString()

    private fun hold(words: String) {
        await(hasText(words))
        text(words).performTouchInput { longClick(centerLeft.copy(x = 4f)) }
        compose.waitForIdle()
    }

    @Test
    fun heldWordsWaitAsAChipAndGoOutAsAQuote() = runTest {
        val machine = open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") })
        hold("Shipping is free.")
        tag("excerpt-0").assertDoesNotExist()
        tag("ask-selection").performClick()
        settle()
        tag("selection-bar").assertDoesNotExist()
        tag("excerpt-0").assertTextEquals("Shipping")
        tag("message").assertIsFocused()
        tag("send").assertIsNotEnabled()
        tag("message").performTextInput("From when?")
        tag("send").performClick()
        settle()
        assertEquals(
            "> Shipping\n\nFrom when?",
            machine.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
        tag("excerpt-0").assertDoesNotExist()
    }

    @Test
    fun aSentQuoteIsDrawnApartFromTheWords() = runTest {
        val words = "> One\n> two\n\n> Three\n\nWhy?\n> not this"
        open(1, { JsonObject(row(it) + ("text" to JsonPrimitive(words))) })
        await(hasText("Why?\n> not this"))
        tag("sent-quote-0").assertTextEquals("One\ntwo")
        tag("sent-quote-1").assertTextEquals("Three")
        tag("sent-quote-2").assertDoesNotExist()
        text("Why?\n> not this").performTouchInput { longClick() }
        text("Copy").performClick()
        assertEquals(words, copied())
    }

    @Test
    fun onlyTheFirstLinesOfAMessageAreItsQuotes() {
        assertEquals(SentText(emptyList(), "a\n> b\n"), "a\n> b\n".sentText())
        assertEquals(SentText(listOf("a\n\nb"), ""), "> a\n>\n> b".sentText())
        assertEquals(SentText(listOf("a"), "  c\n\nd"), ">a\n\n  c\n\nd".sentText())
    }

    @Test
    fun aChipCanBeRemovedAndLeavesTheMessage() = runTest {
        open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") })
        tag("message").performTextInput("Hello")
        hold("Shipping is free.")
        tag("ask-selection").performClick()
        settle()
        tag("remove-excerpt-0").performClick()
        settle()
        tag("excerpt-0").assertDoesNotExist()
        tag("message").assertTextContains("Hello")
    }

    @Test
    fun theBarCopiesTheHeldWordsAndGoes() = runTest {
        open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") })
        hold("Shipping is free.")
        tag("copy-selection").performClick()
        settle()
        assertEquals("Shipping", copied())
        tag("selection-bar").assertDoesNotExist()
    }

    @Test
    fun onlyTheLastPartOfAnAnswerHasItsRow() = runTest {
        open(
            5,
            {
                when (it) {
                    2 -> said(it, "Let me look.")
                    3 ->
                        example(61).changed {
                            put("seq", 3)
                            put("rev", 3)
                        }
                    4 -> said(it, "It is **fixed**.")
                    else -> row(it)
                }
            },
        )
        await(hasText("It is fixed."))
        tag("copy-answer").performClick()
        assertEquals("It is **fixed**.", copied())
        tag("share-answer").performClick()
        val chooser = shadowOf(compose.activity).nextStartedActivity
        val sent = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
        assertEquals("It is **fixed**.", sent.getStringExtra(Intent.EXTRA_TEXT))
    }

    @Test
    fun aRunningTurnHasNoRowYet() {
        fun item(seq: Int, content: ItemContent) =
            TimelineItem("i$seq", seq.toLong(), seq.toLong(), 1, content, 0)
        fun answer(seq: Int) = item(seq, ItemContent.Agent("Agent", null, "Yes", false))
        val rows =
            conversationRows(
                listOf(
                    item(1, ItemContent.User("One")),
                    answer(2),
                    item(3, ItemContent.Notice("Note")),
                    answer(4),
                    item(5, ItemContent.User("Two")),
                    answer(6),
                )
            )
        assertEquals(setOf("i4", "i6"), rows.closingAnswers(running = false))
        assertEquals(setOf("i4"), rows.closingAnswers(running = true))
        val own =
            conversationRows(
                listOf(
                    item(1, ItemContent.User("One")),
                    answer(2),
                    item(3, ItemContent.Notice("Ended", startsTurn = true)),
                    answer(4),
                )
            )
        assertEquals(setOf("i2"), own.closingAnswers(running = true))
    }

    @Test
    fun severalExcerptsKeepTheirLinesAndCountTowardsTheLimit() {
        val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "one\n\ntwo")
        val draft = Draft("Why?").withExcerpts(listOf(quote, quote.copy(text = "three"), quote))
        assertEquals("> one\n> \n> two\n\n> three\n\nWhy?", draft.message)
        assertTrue(draft.sendable)
        val full = draft.edit("x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH), 100_000)
        assertTrue(full.overfull)
        assertFalse(full.sendable)
        assertFalse(Draft().withExcerpts(listOf(quote)).sendable)
    }
}
