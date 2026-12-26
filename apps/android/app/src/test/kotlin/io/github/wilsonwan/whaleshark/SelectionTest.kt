package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class SelectionTest : ConversationFixture() {
    @Test
    fun pageWordsAreOnlyText() {
        for (bad in
            listOf(
                "null",
                "3",
                "{}",
                "[]",
                "not JSON",
                "\"  \"",
                "\"${"a".repeat(16385)}\"",
            )) assertNull(pageWords(bad))
        assertEquals("One\nTwo", pageWords("\"One\\nTwo\""))
    }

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

    @Test
    fun aTableOffersItsMarkdownAlongsideActionsOnSelectedWords() = runTest {
        val table = "| Name | Count |\n| --- | ---: |\n| **Oak** tree | 3 |"
        open(2, { if (it == 1) row(it) else said(it, "Before\n\n$table\n\nAfter") })
        holdFirstWord("Before")
        text("Copy table").assertDoesNotExist()
        tag("copy-selection").performClick()
        settle()
        holdFirstWord("Oak tree")
        tag("copy-selection").performClick()
        settle()
        assertEquals("Oak", copied())
        holdFirstWord("Oak tree")
        text("Copy table").performClick()
        settle()
        assertEquals(table, copied())
        compose
            .onNode(hasStateDescription("Table copied"))
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        holdFirstWord("Oak tree")
        tag("ask-selection").performClick()
        settle()
        tag("excerpt-0").assertTextEquals("Oak")
    }

    @Test
    fun aProofNoteNamesTheProofInTheQuestion() = runTest {
        val message = notesMessage("Map", listOf(ProofNote(0.5, 0.5, "Bigger digits")), false)
        val fake = open(1, { JsonObject(row(it) + ("text" to JsonPrimitive(message))) })
        holdFirstWord("Bigger digits", useUnmergedTree = true)
        tag("ask-selection").performClick()
        settle()
        tag("excerpt-0").assertTextEquals("note 1 on “Map” · Bigger")
        tag("message").performTextInput("Why?")
        tag("send").performClick()
        settle()
        assertEquals(
            "From note 1 on “Map”:\n\n> Bigger\n\nWhy?",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
    }

    @Test
    fun heldWordsWaitAsAChipAndGoOutAsAQuote() = runTest {
        val machine = open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") })
        holdFirstWord("Shipping is free.")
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
        assertFalse("quotes" in machine.params("sessions.send").single())
        tag("excerpt-0").assertDoesNotExist()
    }

    @Test
    fun aQuoteCarriesItsPlaceWhenTheComputerKnowsIt() = runTest {
        val machine =
            open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") }) {
                drop()
                features = listOf(QUOTE_PLACES)
                connect()
            }
        holdFirstWord("Shipping is free.")
        tag("ask-selection").performClick()
        settle()
        tag("message").performTextInput("When?")
        tag("send").performClick()
        settle()
        val sent = machine.params("sessions.send").single()
        assertEquals("> Shipping\n\nWhen?", sent["text"]?.jsonPrimitive?.content)
        val quote = sent.getValue("quotes").jsonArray.single().jsonObject
        assertEquals("a2", quote.getValue("item").jsonPrimitive.content)
    }

    @Test
    fun repeatedWordsInTheSecondPartKeepThatPart() = runTest {
        val machine =
            open(
                3,
                {
                    when (it) {
                        1 -> row(it)
                        2 -> said(it, "Second choice.\n\n")
                        else -> said(it, "Second paragraph.")
                    }
                },
            ) {
                drop()
                features = listOf(QUOTE_PLACES)
                connect()
            }
        holdFirstWord("Second paragraph.")
        tag("ask-selection").performClick()
        settle()
        tag("message").performTextInput("When?")
        tag("send").performClick()
        settle()
        val sent = machine.params("sessions.send").single()
        val quote = sent.getValue("quotes").jsonArray.single().jsonObject
        assertEquals("a3", quote.getValue("item").jsonPrimitive.content)
        assertEquals(3L, quote.getValue("seq").jsonPrimitive.long)
    }

    @Test
    fun aRepeatedNameInCodeKeepsThePartWithTheCode() = runTest {
        val machine =
            open(
                3,
                {
                    when (it) {
                        1 -> row(it)
                        2 -> said(it, "Second choice.\n\n")
                        else -> said(it, "~~~\nSecond()\n~~~")
                    }
                },
            ) {
                drop()
                features = listOf(QUOTE_PLACES)
                connect()
            }
        holdFirstWord("Second()")
        tag("ask-selection").performClick()
        settle()
        tag("message").performTextInput("When?")
        tag("send").performClick()
        settle()
        val sent = machine.params("sessions.send").single()
        assertEquals(
            "a3",
            sent.getValue("quotes").jsonArray.single().jsonObject["item"]?.jsonPrimitive?.content,
        )
    }

    @Test
    fun identicalExcerptsKeepTheFirstPlace() {
        val first = Excerpt(ExcerptKind.QUOTE, "Agent", "Same", AnswerPlace("a", 1))
        val second = first.copy(place = AnswerPlace("b", 2))
        val draft = Draft().withExcerpts(listOf(first, second))
        assertEquals("> Same", draft.message)
        assertEquals(listOf(first), draft.excerpts)
    }

    private fun quoted(seq: Int, item: String, another: Boolean = false) = buildJsonObject {
        row(seq).forEach { (key, value) -> put(key, value) }
        put("text", if (another) "> Shipping\n\n> free\n\nWhen?" else "> Shipping\n\nWhen?")
        putJsonArray("quotes") {
            addJsonObject {
                put("item", item)
                put("seq", 1)
                put("start", 0)
                put("end", 10)
            }
            if (another)
                addJsonObject {
                    put("item", "a1")
                    put("seq", 1)
                    put("start", 12)
                    put("end", 18)
                }
        }
    }

    @Test
    fun theQuoteLoadsAnEarlierAnswer() = runTest {
        open(
            110,
            {
                when (it) {
                    1 -> said(it, "Shipping is free.")
                    110 -> quoted(it, "a1")
                    else -> row(it)
                }
            },
        ) {
            drop()
            features = listOf(QUOTE_PLACES)
            connect()
        }
        await(hasTestTag("sent-quote-0"))
        tag("sent-quote-0").performClick()
        repeat(12) { settle() }
        await(hasText("Shipping is free."))
        tag("marked-answer").assertExists()
        compose.mainClock.advanceTimeBy(2100)
        tag("marked-answer").assertDoesNotExist()
    }

    @Test
    fun aDifferentAnswerAtThatPlaceDoesNotGetALink() = runTest {
        open(
            2,
            { if (it == 1) said(it, "Shipping is free.") else quoted(it, "gone", another = true) },
        ) {
            drop()
            features = listOf(QUOTE_PLACES)
            connect()
        }
        await(hasTestTag("sent-quote-0"))
        tag("sent-quote-0").assertHasNoClickAction()
        tag("sent-quote-1").assertHasClickAction()
    }

    @Test
    fun aSentQuoteIsDrawnApartFromTheWords() = runTest {
        val words = "> One\n> two\n\n> Three\n\nWhy?\n> not this"
        open(1, { JsonObject(row(it) + ("text" to JsonPrimitive(words))) })
        await(hasText("Why?\n> not this"))
        tag("sent-quote-0").assertTextEquals("One\ntwo").assertHasNoClickAction()
        tag("sent-quote-1").assertTextEquals("Three")
        tag("sent-quote-2").assertDoesNotExist()
        text("Why?\n> not this").performTouchInput { longClick() }
        text("Copy").performClick()
        assertEquals(words, copied())
    }

    @Test
    fun onlyTheSelectedQuoteHasAPlace() {
        val excerpt = Excerpt(ExcerptKind.QUOTE, "Agent", "🐋\nA", AnswerPlace("a", 1))
        val excerpts = listOf(excerpt.copy(place = null), excerpt)
        val links = excerpts.quoteLinks()
        val sent = excerpts.with("> hand\n\nWhy?").sentText(links)
        assertEquals(listOf("🐋\nA", "🐋\nA", "hand"), sent.quotes)
        assertEquals(mapOf(1 to links.single()), sent.links)
        assertEquals("Why?", sent.text)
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
        holdFirstWord("Shipping is free.")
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
        holdFirstWord("Shipping is free.")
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
