package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.ComponentDialog
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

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
    fun theSelectedOccurrenceSurvivesFormattingSkippedCodeAndClipping() = runTest {
        val blocks = parseMarkdown("Title\n\n~~~\nhidden\n~~~\n\n🍏 **same**   same end.")
        val answer = SpokenAnswer(blocks, skipCode = true)
        val text = (answer.rendered.last() as MarkdownBlock.Prose).text
        assertEquals("🍏 same same end.", answer.parts[1])
        assertEquals(ReadingStart(1, 8), selectedStart(listOf(text.subSequence(8, 12))))
        assertEquals(ReadingStart(1, 8), selectedStart(listOf(text.subSequence(11, 13))))
        assertNull(selectedStart(listOf(text.subSequence(7, 10))))
        assertNull(selectedStart(listOf((answer.rendered[1] as MarkdownBlock.Code).words)))
    }

    @Test
    fun readingASelectionClearsTheBarAndLeavesTheDraftAndClipboardAlone() = runTest {
        val speakers = FakeSpeakers()
        val player = ReadAloudPlayer(backgroundScope, { speakers }, speakers.turn) { 1.0 }
        val settings = ReadAloudSettings().apply { choose { copy(with = ReadWith.DEVICE) } }
        val spoken = mutableListOf<String>()
        val voice =
            object : Voice {
                override fun say(text: String): Utterance {
                    spoken += text
                    return object : Utterance {
                        override suspend fun next() = Sound(ShortArray(2), 24_000)
                    }
                }
            }
        val reader =
            ReadAloud(
                settings,
                MutableStateFlow(emptyList()),
                player,
                { {} },
                { voice },
                backgroundScope,
                worker = StandardTestDispatcher(testScheduler),
            )
        around = { content ->
            CompositionLocalProvider(LocalReadAloud provides reader) { content() }
        }
        val answer = "~~~\nSkipped\n~~~\n\nFirst.\n\nNext words."
        open(2, { if (it == 1) row(it) else said(it, answer) })
        holdFirstWord("Skipped")
        tag("read-selection").assertDoesNotExist()
        tag("copy-selection").performClick()
        settle()
        val clipboard = copied()
        assertEquals("Skipped", clipboard)
        tag("message").performTextInput("Draft")
        holdFirstWord("Next words.")
        tag("read-selection").assertTextEquals("Read from here").performClick()
        settle()
        assertEquals(listOf("Next words."), spoken)
        assertEquals(1, player.markedPart)
        tag("selection-bar").assertDoesNotExist()
        tag("message").assertTextContains("Draft")
        assertEquals(clipboard, copied())
        player.stop()
    }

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
        tag("copy-table-cells").performScrollTo().performClick()
        settle()
        assertEquals("Name\tCount\nOak tree\t3", copied())
        holdFirstWord("Oak tree")
        tag("ask-selection").assertIsDisplayed().performClick()
        settle()
        tag("excerpt-0").assertTextEquals("Oak")
    }

    @Test
    fun selectionAndQuotesUseTheWholeFormulaEvenFromAnInnerWord() = runTest {
        val source = "Use \\(x_1^2\\) and \$y$"
        val words = (parseMarkdown(source).single() as MarkdownBlock.Prose).text
        assertEquals(source, selectionText(listOf(words)))
        val at = source.indexOf('x')
        assertEquals("\\(x_1^2\\)", selectionText(listOf(words.subSequence(at, at + 1))))
        val display = "$$\n\\frac{1}{2}\n$$"
        val block = parseMarkdown(display).single() as MarkdownBlock.Prose
        val shown = block.text.withFormulaPictures(setOf(display))
        assertFalse('\n' in shown.text)
        assertEquals(display, selectionText(listOf(shown)))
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

    private suspend fun TestScope.askAboutShipping(setup: suspend FakeMachine.() -> Unit = {}) =
        open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") }, setup).also {
            holdFirstWord("Shipping is free.")
            tag("ask-selection").performClick()
            settle()
        }

    private val withPlaces: suspend FakeMachine.() -> Unit = {
        drop()
        features = listOf(QUOTE_PLACES)
        connect()
    }

    private fun FakeMachine.sentText() =
        params("sessions.send").single().getValue("text").jsonPrimitive.content

    @Test
    fun quoteDictationCancelsBeforeTheSheetAndCloseWaitsForTheFinalWords() = runTest {
        shadowOf(compose.activity.application)
            .grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = askAboutShipping {
            drop()
            features = listOf(QUOTE_PLACES, "dictation")
            connect()
        }
        val mic = TestMicrophone()
        sessions.microphone = mic
        tag("message").performTextInput("Message")
        tag("excerpt-0").performClick()
        settle()
        val field = tag("comment")
        field.performTextInput("When")
        field.pressDictate()
        settle()
        assertEquals(1, mic.starts)
        fake.piece("tomorrow")
        settle()
        field.assertTextContains("When tomorrow").performKeyInput { pressKey(Key.Escape) }
        settle()
        field.assertTextContains("When")
        assertEquals(1, mic.releases)
        field.pressDictate()
        settle()
        tag("close-sheet").performClick()
        settle()
        field.assertExists()
        fake.piece("exactly?")
        fake.ended()
        settle()
        field.assertDoesNotExist()
        tag("excerpt-0").assertTextEquals("When exactly? · Shipping")
        tag("message").assertTextContains("Message")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun theSheetOfAddedWordsClosesWhenNothingWasHeard() = runTest {
        shadowOf(compose.activity.application)
            .grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = askAboutShipping {
            drop()
            features = listOf(QUOTE_PLACES, "dictation")
            connect()
        }
        val mic = TestMicrophone()
        sessions.microphone = mic
        tag("excerpt-0").performClick()
        settle()
        val field = tag("comment")
        field.performTextInput("When?")
        field.pressDictate()
        settle()
        assertEquals(1, mic.starts)
        tag("close-sheet").performClick()
        settle()
        field.assertExists()
        fake.ended()
        settle()
        field.assertDoesNotExist()
        tag("excerpt-0").assertTextEquals("When? · Shipping")
    }

    @Test
    fun aCommentOnALabelIsAMessageByItself() = runTest {
        val machine = askAboutShipping(withPlaces)
        tag("send").assertIsNotEnabled()
        tag("excerpt-0")
            .assertHeightIsAtLeast(touchTarget)
            .assertContentDescriptionEquals("From Fake agent: Shipping")
            .performClick()
        settle()
        text("From Fake agent").assertExists()
        tag("excerpt-words").assert(hasAnyDescendant(hasText("Shipping")))
        tag("comment").performTextInput("From\nwhen? ")
        owner.value = Any()
        settle()
        tag("comment").assertTextContains("From\nwhen? ")
        tag("close-sheet").performClick()
        settle()
        tag("comment").assertDoesNotExist()
        tag("excerpt-0")
            .assertTextEquals("From when? · Shipping")
            .assertContentDescriptionEquals("Comment: From when?. From Fake agent: Shipping")
        tag("send").performClick()
        settle()
        assertEquals("> Shipping\n\nFrom\nwhen?", machine.sentText())
        val quote = machine.params("sessions.send").single().getValue("quotes").jsonArray.single()
        assertEquals("10", quote.jsonObject["end"]?.jsonPrimitive?.content)
        tag("excerpt-0").assertDoesNotExist()
    }

    @Test
    fun anEmptiedCommentLeavesOnlyTheWords() = runTest {
        askAboutShipping()
        tag("excerpt-0").performClick()
        settle()
        tag("comment").performTextInput("When?")
        tag("comment").performTextReplacement("  ")
        settle()
        compose.runOnUiThread {
            (ShadowDialog.getLatestDialog() as ComponentDialog)
                .onBackPressedDispatcher
                .onBackPressed()
        }
        settle()
        tag("excerpt-0").assertTextEquals("Shipping")
        tag("send").assertIsNotEnabled()
    }

    @Test
    fun theSheetOfALabelCopiesAndRemovesItsWords() = runTest {
        askAboutShipping()
        tag("excerpt-0").performClick()
        settle()
        tag("copy-excerpt").performScrollTo().performClick()
        settle()
        assertEquals("Shipping", copied())
        tag("remove-excerpt").performScrollTo().performClick()
        settle()
        tag("remove-excerpt").assertDoesNotExist()
        tag("excerpt-0").assertDoesNotExist()
    }

    @Test
    fun theSheetOfALabelLeadsToItsAnswer() = runTest {
        open(
            110,
            { if (it == 1) said(it, "Shipping is free.") else row(it) },
            withPlaces,
        )
        val place = AnswerPlace("a1", 1)
        sessions.composer!!.ask(Excerpt(ExcerptKind.QUOTE, "Agent", "Shipping", place))
        settle()
        tag("excerpt-0").performClick()
        settle()
        tag("go-to-excerpt").performScrollTo().performClick()
        repeat(12) { settle() }
        tag("go-to-excerpt").assertDoesNotExist()
        await(hasText("Shipping is free."))
        tag("marked-answer").assertExists()
        tag("excerpt-0").assertTextEquals("Shipping")
    }

    @Test
    fun theSheetOfALabelChangesNothingWhileTheMessageIsOnItsWay() = runTest {
        askAboutShipping()
        sessions.drafts.beginSend(DraftKey(sessions.machineId, "s"))
        settle()
        tag("excerpt-0").performClick()
        settle()
        tag("comment").assertIsNotEnabled()
        tag("remove-excerpt").assertIsNotEnabled()
        tag("copy-excerpt").assertIsEnabled()
        tag("close-sheet").performClick()
        settle()
        tag("excerpt-0").assertTextEquals("Shipping")
    }

    @Test
    fun wordsWithoutACommentHaveNoFieldForOne() = runTest {
        open(1)
        sessions.composer!!.ask(Excerpt(ExcerptKind.TERMINAL, "the terminal", "$ ls\nsrc"))
        settle()
        tag("excerpt-0").performClick()
        settle()
        tag("excerpt-words").assert(hasAnyDescendant(hasText("$ ls\nsrc")))
        tag("comment").assertDoesNotExist()
        tag("go-to-excerpt").assertDoesNotExist()
        tag("copy-excerpt").assertExists()
    }

    private val plan =
        """
        # The *plan*

        First **pack** the [cups](https://example.com/cups).

        1. Wrap them
           - in paper
           - in a box:

             ~~~sh
             pack --all
             ~~~

        ---

        > Handle with care

        ~~~
        one

        two
        ~~~

        | Name | Count |
        | --- | ---: |
        | **Oak** | 3 |

        ![A cup](cup.png)
        """
            .trimIndent()

    @Test
    fun thePartsOfAnAnswerAreQuotedWithoutMarkdown() = runTest {
        val parts = parseMarkdown(plan, pictures = true).answerParts()
        assertEquals(
            listOf(
                "The plan",
                "First pack the cups.",
                "Wrap them",
                "in paper",
                "in a box:\npack --all",
                "Handle with care",
                "one\n\ntwo",
                "Name | Count\nOak | 3",
            ),
            parts.map { it.text },
        )
        assertEquals(listOf("", "•"), parts[3].markers)
        assertEquals(listOf(QUOTED), parts[5].markers)
        assertFalse(parseMarkdown("---\n\n![A cup](cup.png)", pictures = true).hasParts())
    }

    @Test
    fun aChosenPartGoesIntoTheBoxWithItsComment() = runTest {
        val machine =
            open(
                3,
                {
                    when (it) {
                        1 -> row(it)
                        2 -> said(it, "Cups\n\n")
                        else -> said(it, "- Cups\n- Plates")
                    }
                },
                withPlaces,
            )
        await(hasTestTag("quote-part"))
        tag("quote-part").assertContentDescriptionEquals("Quote a part").performClick()
        settle()
        tag("add-part").assertDoesNotExist()
        tag("part-0").assertTextEquals("Cups").assertIsNotSelected()
        tag("part-1").assertTextEquals("•", "Cups").performClick()
        settle()
        tag("part-1").assertIsSelected()
        tag("comment").performTextInput("How many?")
        owner.value = Any()
        settle()
        tag("add-part").performClick()
        settle()
        tag("parts").assertDoesNotExist()
        tag("message").assertIsFocused()
        tag("excerpt-0").assertTextEquals("How many? · Cups")
        tag("send").performClick()
        settle()
        assertEquals("> Cups\n\nHow many?", machine.sentText())
        val sent = machine.params("sessions.send").single()
        val quote = sent.getValue("quotes").jsonArray.single().jsonObject
        assertEquals("a3", quote.getValue("item").jsonPrimitive.content)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 1.5f)
    fun theWayToYourMessageLeavesTheButtonsOfAnAnswerFree() = runTest {
        open(
            2,
            {
                if (it == 1) row(it)
                else said(it, (1..30).joinToString("\n\n") { line -> "Line $line" })
            },
        )
        settle()
        tag("own-message").assertContentDescriptionEquals("Your message")
        val way = tag("own-message").getUnclippedBoundsInRoot()
        val quote = tag("quote-part").getUnclippedBoundsInRoot()
        assertTrue(quote.right <= way.left)
        tag("quote-part").performClick()
        settle()
        tag("parts").assertExists()
    }

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun theOnlyPartIsChosenAndClosingAddsNothing() = runTest {
        open(2, { if (it == 1) row(it) else said(it, "Shipping is free.") })
        await(hasTestTag("quote-part"))
        compose
            .onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.CustomActions))
            .performCustomAccessibilityActionWithLabel("Quote a part")
        settle()
        tag("part-0").assertIsSelected()
        tag("comment").performTextInput("When?")
        tag("close-sheet").performClick()
        settle()
        tag("add-part").assertDoesNotExist()
        tag("excerpt-0").assertDoesNotExist()
        tag("quote-part").performClick()
        settle()
        tag("comment").assertTextEquals("Comment", "")
    }

    @Test
    fun aLaterQuoteOfASentMessageStandsBetweenEmptyLines() {
        val sent = "> a\n\none\n\n> b\n> c\n\ntwo\n> no\n\n> d".sentText()
        assertEquals(
            SentText(listOf("a", "b\nc", "d"), "", before = mapOf(1 to "one", 2 to "two\n> no")),
            sent,
        )
        val source = "From Plan:\n\n> a\n\none".sentText()
        assertEquals(SentText(listOf("a"), "one", before = mapOf(0 to "From Plan:")), source)
        val fenced = "> a\n\n~~~\n\n> b\n\n~~~\n\n> c\n\n```> d```\n\n> e"
        assertEquals(listOf("a", "c", "e"), fenced.sentText().quotes)
        assertEquals("~~~\n\n> b\n\n~~~", fenced.sentText().before[1])
    }

    @Test
    fun quotesWithPlacesKeepTheirCommentsInOrder() {
        val place = AnswerPlace("a", 1)
        val first = Excerpt(ExcerptKind.QUOTE, "Agent", "one", place, "Why?")
        val excerpts =
            listOf(first, first.copy(text = "two", place = null), first.copy(text = "three"))
        val message = excerpts.with("/plan > four\n\nThanks", "/plan")
        assertEquals(
            "/plan\n\n> one\n\nWhy?\n\n> two\n\nWhy?\n\n> three\n\nWhy?\n\n> four\n\nThanks",
            message,
        )
        val links = excerpts.quoteLinks("/plan")
        assertEquals(listOf("> one", "> three"), links.map { message.substring(it.start, it.end) })
        val sent = message.sentText(links)
        assertEquals(listOf("one", "two", "three", "four"), sent.quotes)
        assertEquals(setOf(0, 2), sent.links.keys)
        assertEquals(
            mapOf(0 to "/plan", 1 to "Why?", 2 to "Why?", 3 to "Why?"),
            sent.before,
        )
        assertEquals("Thanks", sent.text)
    }

    @Test
    fun theSameWordsAreJoinedUnlessTheirCommentsDiffer() {
        val bare = Excerpt(ExcerptKind.QUOTE, "Agent", "Same", AnswerPlace("a", 1))
        val why = bare.copy(place = AnswerPlace("b", 2)).withComment(" Why?\r\n")
        val how = bare.withComment("How?")
        assertEquals("Why?", why.comment)
        val joined = bare.withComment("Why?")
        assertEquals(listOf(joined), listOf(bare, why).distinctExcerpts())
        assertEquals(listOf(why), listOf(why, bare, why).distinctExcerpts())
        assertEquals(listOf(why, how), listOf(why, how, bare).distinctExcerpts())
        assertNull(bare.copy(kind = ExcerptKind.TERMINAL).withComment("Why?").comment)
        assertEquals("How? · Same", listOf(bare.copy(text = "Other"), how).name())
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
