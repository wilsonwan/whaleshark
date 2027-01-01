package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Parcel
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.watch.sessionData
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class SideChatTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private suspend fun TestScope.show(
        count: Int = 40,
        rowAt: (Int) -> JsonObject = { row(it) },
        setup: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            open(count, rowAt) {
                drop()
                haveSideChats()
                setup()
                connect()
            }
        settle()
        await(hasTestTag("timeline"))
        settle()
        return fake
    }

    private fun TestScope.menu() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        settle()
    }

    private fun TestScope.openFromMenu() {
        menu()
        tag("session-side-chat").performScrollTo().performClick()
        repeat(3) { settle() }
        tag("side-chat").assertIsDisplayed()
    }

    private fun TestScope.askAside(text: String) {
        box().performTextInput(text)
        tag("send-side-chat").performClick()
        repeat(3) { settle() }
    }

    private suspend fun TestScope.history(count: Int): FakeMachine {
        val fake = show { publish("side-1", *(1..count).map { row(it) }.toTypedArray()) }
        openFromMenu()
        askAside("Recent question")
        fake.answerAside("side-1", "Recent answer")
        repeat(3) { settle() }
        await(hasText("Recent answer"))
        return fake
    }

    @Test
    fun earlierSideQuestionsKeepTheReadingPosition() = runTest {
        val fake = history(100)
        val gate = fake.hold("timeline.fetch")
        val list = tag("side-timeline")
        list.performScrollToKey("u51")
        settle()
        val first = text("message 51")
        val before = first.assertIsDisplayed().getUnclippedBoundsInRoot().top
        gate.complete(Unit)
        repeat(3) { settle() }
        assertFalse(sessions.sideChat("s").timeline!!.snapshot.value.older)
        assertEquals(before, first.assertIsDisplayed().getUnclippedBoundsInRoot().top)
        askAside("New question")
        await(hasText("New question"))
    }

    private suspend fun TestScope.detachedChat(): FakeMachine {
        val fake = history(1050)
        val store = sessions.sideChat("s").timeline!!
        repeat(20) {
            store.loadOlder()
            testScheduler.runCurrent()
        }
        assertTrue(store.snapshot.value.detached)
        settle()
        return fake
    }

    @Test
    fun detachedSideChatOffersLatest() = runTest {
        detachedChat()
        val latest = hasContentDescription("Jump to latest") and inSheet
        await(latest)
        compose.onNode(latest).assertIsDisplayed().performClick()
        settle()
        await(hasText("Recent answer"))
        assertFalse(sessions.sideChat("s").timeline!!.snapshot.value.detached)
    }

    @Test
    fun detachedSideChatFollowsAnswersWhenSending() = runTest {
        val fake = detachedChat()
        askAside("Another question")
        assertFalse(sessions.sideChat("s").timeline!!.snapshot.value.detached)
        fake.answerAside("side-1", "Another answer")
        repeat(3) { settle() }
        await(hasText("Another answer"))
    }

    @Test
    fun reopeningADeletedChatFollowsUndoOnAnotherDevice() = runTest {
        val fake = history(1)
        fake.deleteAside("side-1")
        settle()
        text("Side chat deleted").assertIsDisplayed()
        tag("close-side-chat").performClick()
        settle()
        openFromMenu()
        text("Side chat deleted").assertIsDisplayed()
        fake.restoreAside("side-1")
        repeat(3) { settle() }
        text("Side chat deleted").assertDoesNotExist()
        await(hasText("Recent answer"))
    }

    @Test
    fun detachedSideChatCanBeDeletedAndRestored() = runTest {
        detachedChat()
        tag("side-chat-menu").performClick()
        tag("delete-side-chat").performClick()
        repeat(3) { settle() }
        text("Side chat deleted").assertIsDisplayed()
        tag("undo-side-chat").performClick()
        repeat(3) { settle() }
        await(hasText("Recent answer"))
    }

    private fun box() = compose.onNode(hasTestTag("message") and inSheet)

    private val inSheet = hasAnyAncestor(hasTestTag("side-chat"))

    private fun dp(value: Int) = with(compose.density) { value.dp.toPx() }

    private fun finger(act: TouchInjectionScope.() -> Unit) = timeline.performTouchInput(act)

    private fun TouchInjectionScope.pull(by: Int, steps: Int = 10) =
        repeat(steps) { moveBy(Offset(0f, -dp(by) / steps)) }

    private fun Map<String, List<Any?>>.writtenAndRead(): Map<String, List<Any?>> {
        val parcel = Parcel.obtain()
        try {
            parcel.writeMap(this)
            parcel.setDataPosition(0)
            val loader = SideChatTest::class.java.classLoader
            return buildMap {
                parcel.readMap(this, loader, String::class.java, List::class.java)
            }
        } finally {
            parcel.recycle()
        }
    }

    private fun FakeMachine.count(method: String) = calls.count { it.method == method }

    @Test
    fun sideChatStaysInOneRowAsTheKeyboardOpens() = runTest {
        show()
        openFromMenu()
        box().performClick().assertIsFocused()
        val ime = TestKeyboard(box())
        fun gap() = tag("send-side-chat").getBoundsInRoot().top - box().getBoundsInRoot().top
        val before = gap()
        compose.runOnIdle { ime.start(show = true) }
        for (height in listOf(60, 180, 240)) {
            compose.runOnIdle { ime.move(height) }
            settle()
            assertEquals(before, gap())
        }
        compose.runOnIdle { ime.end() }
        settle()
        assertEquals(before, gap())
    }

    @Test
    fun aLargePasteStaysInTheSideChat() = runTest {
        val fake = show { capabilities("files", "sideChat") }
        val long = "a".repeat(5001)
        tag("message").performTextInput(long)
        settle()
        assertArrayEquals(long.encodeToByteArray(), fake.uploaded.single())
        openFromMenu()
        box().performTextInput(long)
        box().assertTextContains(long)
        assertEquals(1, fake.uploaded.size)
    }

    @Test
    fun aPullPastTheEndSaysWhatItDoesAndOpensTheSheet() = runTest {
        val fake = show()
        finger {
            down(center)
            pull(60)
        }
        tag("pull-hint").assertTextEquals("Pull up for a side chat")
        assertEquals(0, fake.count("sideChats.open"))
        finger { pull(80) }
        tag("pull-hint").assertTextEquals("Let go to open")
        finger { pull(-80) }
        tag("pull-hint").assertTextEquals("Pull up for a side chat")
        finger { pull(80) }
        finger { up() }
        repeat(3) { settle() }
        tag("pull-hint").assertDoesNotExist()
        tag("side-chat").assertIsDisplayed()
        assertEquals(1, fake.count("sideChats.open"))
        box().assertIsNotFocused()
    }

    @Test
    fun aShortPullGoesBack() = runTest {
        val fake = show()
        finger {
            down(center)
            pull(60)
            up()
        }
        repeat(3) { settle() }
        tag("side-chat").assertDoesNotExist()
        tag("pull-hint").assertDoesNotExist()
        assertEquals(0, fake.count("sideChats.open"))
    }

    @Test
    fun aScrollThatRunsIntoTheEndOpensNothing() = runTest {
        val fake = show()
        timeline.performSemanticsAction(SemanticsActions.ScrollBy) { assertTrue(it(0f, -dp(100))) }
        settle()
        finger {
            down(center)
            pull(400)
        }
        tag("pull-hint").assertDoesNotExist()
        finger { up() }
        timeline.performSemanticsAction(SemanticsActions.ScrollBy) { assertTrue(it(0f, -dp(300))) }
        finger { swipeUp(durationMillis = 60) }
        repeat(3) { settle() }
        tag("side-chat").assertDoesNotExist()
        assertEquals(0, fake.count("sideChats.open"))
    }

    @Test
    fun anAgentThatCannotHaveOneShowsNothingOfIt() = runTest {
        open(40)
        await(hasText("message 40"))
        finger {
            down(center)
            pull(200)
        }
        tag("pull-hint").assertDoesNotExist()
        finger { up() }
        menu()
        tag("session-side-chat").assertDoesNotExist()
    }

    @Test
    fun theSheetIsHalfHighThenFullAndAwayAgain() = runTest {
        show()
        openFromMenu()
        val sheet = tag("side-chat")
        val window = compose.onRoot().getUnclippedBoundsInRoot()
        val half = sheet.getUnclippedBoundsInRoot()
        assertEquals(window.bottom.value / 2, (half.bottom - half.top).value, 2f)
        tag("side-chat-top").performSemanticsAction(SemanticsActions.Expand)
        settle()
        assertTrue(sheet.getUnclippedBoundsInRoot().top < 60.dp)
        tag("side-chat-top").performTouchInput {
            down(center)
            repeat(10) { moveBy(Offset(0f, dp(40))) }
            advanceEventTime(500)
            up()
        }
        settle()
        assertEquals(half.top.value, sheet.getUnclippedBoundsInRoot().top.value, 2f)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
        sheet.assertDoesNotExist()
        timeline.assertIsDisplayed()
    }

    @Test
    fun sideQuestionsRequireReviewAndOnlyOfferFolderSecrets() = runTest {
        val fake = show { features += "message-secrets" }
        openFromMenu()
        box().performClick().performTextInput("Which port? ")
        box().performTextInput(pastedKey)
        tag("temporary-key").assertIsNotEnabled()
        tag("send-side-chat").assertIsNotEnabled()
        compose.runOnIdle { assertFalse(sessions.sideChat("s").send()) }
        tag("cancel-key").performClick()
        box().performTextReplacement("use 🔒TOKEN")
        tag("send-side-chat").assertIsNotEnabled()
        box().performClick().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertTrue(fake.params("sideChats.send").isEmpty())
    }

    @Test
    fun physicalReturnSendsTheSideQuestionAndNeverStopsTheReply() = runTest {
        val fake = show()
        openFromMenu()
        box().performClick().performTextInput("Which port?")
        box().performKeyInput { pressKey(Key.Enter) }
        repeat(3) { settle() }
        tag("stop-side-chat").assertExists()
        box().assertIsFocused().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertEquals(JsonPrimitive("Which port?"), fake.params("sideChats.send").single()["text"])
        assertEquals(0, fake.count("sideChats.stop"))
        assertEquals(0, fake.count("sessions.send"))
    }

    @Test
    fun aQuestionIsAnsweredAndStaysWhenTheSheetCloses() = runTest {
        val fake = show()
        openFromMenu()
        compose
            .onNodeWithText("Ask about this session while the agent goes on.", substring = true)
            .assertIsDisplayed()
        tag("send-side-chat").assertIsNotEnabled()
        askAside("Which port?")
        assertEquals(
            "Which port?",
            fake.params("sideChats.send").single().getValue("text").jsonPrimitive.content,
        )
        await(hasText("Which port?") and inSheet)
        tag("stop-side-chat").assertExists()
        fake.answerAside("side-1", "Port 4100.")
        repeat(3) { settle() }
        await(hasText("Port 4100."))
        tag("stop-side-chat").assertDoesNotExist()
        box().performTextInput("And then")
        tag("close-side-chat").performClick()
        settle()
        tag("side-chat").assertDoesNotExist()
        assertEquals(0, fake.count("sessions.send"))
        openFromMenu()
        await(hasText("Port 4100."))
        box().assertTextContains("And then")
    }

    private suspend fun TestScope.quotedChat(last: Int = 240): FakeMachine {
        val answer =
            row(40).changed {
                put("kind", "agent")
                put("author", "Helper")
                put("model", JsonNull)
                put("text", "Port 4100.")
                put("streaming", false)
            }
        val question =
            row(240).changed {
                put("text", "> Port\n\nWhy?")
                putJsonArray("quotes") {
                    addJsonObject {
                        put("item", "u40")
                        put("seq", 40)
                        put("start", 0)
                        put("end", 6)
                    }
                }
            }
        val fake = show {
            features = features + QUOTE_PLACES
            publish(
                "side-1",
                *(1..39).map { row(it) }.toTypedArray(),
                answer,
                *(41..239).map { row(it) }.toTypedArray(),
                question,
                *(241..last).map { row(it) }.toTypedArray(),
            )
        }
        openFromMenu()
        askAside("Next?")
        return fake
    }

    @Test
    fun jumpingToLatestCancelsAFailedSideQuote() = runTest {
        val fake = quotedChat(450)
        val store = sessions.sideChat("s").timeline!!
        assertTrue(store.loadTo(240))
        repeat(3) { settle() }
        assertTrue(store.snapshot.value.detached)
        tag("side-timeline").performScrollToKey("u240")
        fake.failNext("timeline.fetch", "busy", "busy")
        tag("sent-quote-0").performClick()
        repeat(4) { settle() }
        await(hasTestTag("retry-side-chat"))
        compose.onNode(hasContentDescription("Jump to latest") and inSheet).performClick()
        repeat(4) { settle() }
        fake.drop()
        repeat(4) { settle() }
        fake.connect()
        repeat(6) { settle() }
        assertFalse(store.snapshot.value.detached)
        assertEquals(
            1,
            fake.params("timeline.fetch").count { it["before"]?.jsonPrimitive?.content == "41" },
        )
    }

    @Test
    fun reconnectResumesAnInterruptedSideQuote() = runTest {
        val fake = quotedChat()
        await(hasTestTag("sent-quote-0"))
        val held = fake.hold("timeline.fetch")
        tag("sent-quote-0").performClick()
        repeat(4) { settle() }
        assertTrue(sessions.sideChat("s").timeline!!.snapshot.value.loadingOlder)
        fake.drop()
        repeat(4) { settle() }
        held.complete(Unit)
        fake.connect()
        repeat(5) { settle() }
        assertEquals(
            2,
            fake.params("timeline.fetch").count { it["before"]?.jsonPrimitive?.content == "41" },
        )
        assertTrue(sessions.sideChat("s").timeline!!.snapshot.value.items.any { it.seq == 40L })
        compose.onNode(hasTestTag("marked-answer") and inSheet).assertExists()
        text("Port 4100.").assertIsDisplayed()
    }

    @Test
    fun aQuoteOpensItsAnswerInsideTheSheet() = runTest {
        val fake = show { features = features + QUOTE_PLACES }
        openFromMenu()
        askAside("Which port?")
        fake.answerAside("side-1", "Port 4100.")
        repeat(3) { settle() }
        holdFirstWord("Port 4100.")
        tag("ask-selection").performClick()
        settle()
        askAside("Why?")
        val sent = fake.params("sideChats.send").last()
        assertEquals("> Port\n\nWhy?", sent.getValue("text").jsonPrimitive.content)
        assertEquals(1, sent.getValue("quotes").jsonArray.size)
        await(hasTestTag("sent-quote-0"))
        tag("sent-quote-0").performClick()
        repeat(3) { settle() }
        compose.onNode(hasTestTag("marked-answer") and inSheet).assertExists()
        compose.mainClock.advanceTimeBy(2100)
        tag("marked-answer").assertDoesNotExist()
    }

    @Test
    fun newFromADeletedChatJoinsTheQuestionOnAnotherDevice() = runTest {
        val fake = show()
        openFromMenu()
        fake.replaceAside("s", "Which port?")
        repeat(3) { settle() }
        text("Side chat deleted").assertIsDisplayed()
        tag("another-side-chat").performClick()
        repeat(3) { settle() }
        assertEquals("side-2", fake.sideChats.of("s")?.get("id")?.jsonPrimitive?.content)
        await(hasText("Which port?") and inSheet)
        tag("stop-side-chat").assertExists()
        fake.answerAside("side-2", "Port 4100.")
        repeat(3) { settle() }
        await(hasText("Port 4100."))
    }

    @Test
    fun concurrentReplacementOpensTheWinningChat() = runTest {
        val fake = show()
        openFromMenu()
        askAside("Why?")
        fake.answerAside("side-1", "Because.")
        repeat(3) { settle() }
        val reply = fake.hold("sideChats.open")
        fake.failNext("sideChats.open", "conflict", "The side chat has changed.")
        tag("side-chat-menu").performClick()
        tag("new-side-chat").performClick()
        repeat(3) { settle() }
        fake.replaceAside("s", "Which port?")
        repeat(3) { settle() }
        reply.complete(Unit)
        repeat(3) { settle() }
        assertEquals(null, fake.params("sideChats.open").last()["fresh"])
        await(hasText("Which port?") and inSheet)
        tag("undo-new-side-chat").assertDoesNotExist()
        fake.answerAside("side-2", "Port 4100.")
        repeat(3) { settle() }
        askAside("And now?")
        assertEquals(JsonPrimitive("side-2"), fake.params("sideChats.send").last()["chat"])
    }

    @Test
    fun aChatThatFinishesWhileReopeningAcceptsAnotherQuestion() = runTest {
        val fake = show()
        openFromMenu()
        askAside("Which port?")
        tag("stop-side-chat").assertExists()
        tag("close-side-chat").performClick()
        settle()
        val opening = fake.hold("sideChats.open")
        openFromMenu()
        fake.answerAside("side-1", "Port 4100.")
        settle()
        opening.complete(Unit)
        repeat(3) { settle() }
        await(hasText("Port 4100."))
        tag("stop-side-chat").assertDoesNotExist()
        askAside("And then?")
        assertEquals(2, fake.count("sideChats.send"))
    }

    @Test
    fun switchingKeepsEachQuestionAndDraftAndRestoringLeavesTheOtherChat() = runTest {
        val fake = show { features = features + SIDE_CHAT_LIST }
        tag("side-chat-count").assertDoesNotExist()
        openFromMenu()
        askAside("Which port?")
        fake.answerAside("side-1", "Port 4100.")
        repeat(3) { settle() }
        box().performTextInput("First draft")
        tag("side-chat-menu").performClick()
        tag("new-side-chat").performClick()
        repeat(3) { settle() }
        assertEquals(JsonPrimitive(true), fake.params("sideChats.open").last()["create"])
        askAside("Which folder?")
        fake.answerAside("side-2", "The top folder.")
        repeat(3) { settle() }
        box().performTextInput("Second draft")
        tag("close-side-chat").performClick()
        settle()
        tag("side-chat-count").assertTextContains("Side chats (2)").performClick()
        repeat(3) { settle() }
        tag("side-chat-side-1").performClick()
        repeat(3) { settle() }
        box().assertTextContains("First draft")
        await(hasText("Port 4100."))
        tag("side-chat-menu").performClick()
        tag("archive-side-chat").performClick()
        text("Archive “Which port?”?").assertExists()
        tag("confirm").performClick()
        repeat(3) { settle() }
        tag("undo-side-chat").performClick()
        repeat(3) { settle() }
        box().assertTextContains("First draft")
        tag("side-chat-menu").performClick()
        tag("switch-side-chat").performClick()
        repeat(3) { settle() }
        tag("side-chat-side-2").performClick()
        repeat(3) { settle() }
        box().assertTextContains("Second draft")
        assertEquals(JsonPrimitive("side-2"), fake.params("sideChats.open").last()["chat"])
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        repeat(3) { settle() }
        tag("side-chat-side-1").assertIsDisplayed()
        tag("side-chat-side-2").assertIsDisplayed()
        tag("close-side-chat").performClick()
        settle()
        timeline.assertIsDisplayed()
        openFromMenu()
        box().assertTextContains("Second draft")
        assertEquals(0, fake.count("sessions.send"))
    }

    @Test
    fun anArchivedChatCanBeRestoredFromTheListAfterClosingTheSheet() = runTest {
        val fake = show { features = features + SIDE_CHAT_LIST }
        openFromMenu()
        askAside("Where is the entry point?")
        fake.answerAside("side-1", "In the first file.")
        repeat(3) { settle() }
        tag("side-chat-menu").performClick()
        tag("archive-side-chat").performClick()
        tag("confirm").performClick()
        repeat(3) { settle() }
        tag("close-side-chat").performClick()
        settle()
        tag("side-chat-count").assertDoesNotExist()
        openFromMenu()
        tag("side-chat-menu").performClick()
        tag("switch-side-chat").performClick()
        tag("side-chat-archives").performClick()
        repeat(3) { settle() }
        tag("side-chat-side-1").performClick()
        repeat(3) { settle() }
        assertEquals(JsonPrimitive("side-1"), fake.params("sideChats.restore").single()["chat"])
        await(hasText("In the first file."))
    }

    @Test
    fun aNewOneCanBeUndoneAndADeletedOneToo() = runTest {
        val fake = show()
        openFromMenu()
        tag("side-chat-menu").assertDoesNotExist()
        assertEquals(0, fake.count("sideChats.list"))
        askAside("Which port?")
        fake.answerAside("side-1", "Port 4100.")
        repeat(3) { settle() }
        tag("side-chat-menu").performClick()
        tag("new-side-chat").performClick()
        repeat(3) { settle() }
        assertEquals(JsonPrimitive("side-1"), fake.params("sideChats.open").last()["replace"])
        text("Port 4100.").assertDoesNotExist()
        tag("undo-new-side-chat").performClick()
        repeat(3) { settle() }
        await(hasText("Port 4100."))
        tag("undo-new-side-chat").assertDoesNotExist()
        tag("side-chat-menu").performClick()
        tag("delete-side-chat").performClick()
        repeat(3) { settle() }
        text("Side chat deleted").assertIsDisplayed()
        box().assertDoesNotExist()
        tag("undo-side-chat").performClick()
        repeat(3) { settle() }
        await(hasText("Port 4100."))
    }

    @Test
    fun undoOfANewOneGoesAfterAWhile() = runTest {
        val fake = show()
        openFromMenu()
        askAside("Which port?")
        fake.answerAside("side-1", "Port 4100.")
        repeat(3) { settle() }
        tag("side-chat-menu").performClick()
        tag("new-side-chat").performClick()
        repeat(3) { settle() }
        tag("undo-new-side-chat").assertIsDisplayed()
        testScheduler.advanceTimeBy(undoTime)
        settle()
        tag("undo-new-side-chat").assertDoesNotExist()
    }

    @Test
    fun itSaysBeforeTheFirstQuestionThatItCostsMore() = runTest {
        val fake = show { sideChats.costsMore = true }
        val words = "The first answer reads this long conversation again, so it costs more."
        openFromMenu()
        text(words).assertIsDisplayed()
        askAside("Which port?")
        text(words).assertDoesNotExist()
        assertEquals(1, fake.count("sideChats.send"))
    }

    @Test
    fun aProofNoteReachesOnlyTheSideChat() = runTest {
        val message = notesMessage("Map", listOf(ProofNote(0.5, 0.5, "Bigger digits")), false)
        val fake = show(1, { row(it).changed { put("text", message) } })
        holdFirstWord("Bigger digits", useUnmergedTree = true)
        tag("ask-aside").performClick()
        repeat(3) { settle() }
        askAside("Why?")
        assertEquals(
            "From note 1 on “Map”:\n\n> Bigger\n\nWhy?",
            fake.params("sideChats.send").single().getValue("text").jsonPrimitive.content,
        )
        assertEquals(0, fake.count("sessions.send"))
    }

    @Test
    fun heldWordsGoToTheSideChat() = runTest {
        val fake =
            show(
                2,
                {
                    if (it == 1) row(it)
                    else
                        example(61).changed {
                            put("seq", 2)
                            put("rev", 2)
                            put("text", "Shipping is free.")
                        }
                },
            )
        holdFirstWord("Shipping is free.")
        tag("ask-aside").performClick()
        repeat(3) { settle() }
        compose.onNode(hasTestTag("excerpt-0") and inSheet).assertTextEquals("Shipping")
        box().assertIsFocused()
        askAside("From when?")
        assertEquals(
            "> Shipping\n\nFrom when?",
            fake.params("sideChats.send").single().getValue("text").jsonPrimitive.content,
        )
    }

    @Test
    fun aPartOfASideAnswerGoesToTheSideChatAndLeadsBackToItsAnswer() = runTest {
        val fake = history(0)
        compose.onNode(hasTestTag("quote-part") and inSheet).performClick()
        repeat(3) { settle() }
        tag("comment").performTextInput("Since when?")
        tag("add-part").performClick()
        repeat(3) { settle() }
        box().assertIsFocused()
        val label = compose.onNode(hasTestTag("excerpt-0") and inSheet)
        label.assertTextEquals("Since when? · Recent answer").performClick()
        repeat(3) { settle() }
        tag("go-to-excerpt").performScrollTo().performClick()
        repeat(6) { settle() }
        compose.onNode(hasTestTag("marked-answer") and inSheet).assertExists()
        tag("send-side-chat").performClick()
        repeat(3) { settle() }
        assertEquals(
            "> Recent answer\n\nSince when?",
            fake.params("sideChats.send").last().getValue("text").jsonPrimitive.content,
        )
        assertEquals(0, fake.count("sessions.send"))
    }

    @Test
    fun aDictatedQuestionGoesToTheSideChatAndClosingStopsTheMicrophone() = runTest {
        val mic = TestMicrophone()
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val fake = show { features = features + "dictation" }
        sessions.microphone = mic
        openFromMenu()
        val dictate = compose.onNode(hasTestTag("dictate") and inSheet)
        dictate.performClick()
        settle()
        dictate.performClick()
        settle()
        fake.piece("which port")
        fake.ended()
        settle()
        box().assertTextContains("which port", substring = true, ignoreCase = true)
        dictate.performClick()
        settle()
        assertEquals(2, mic.starts)
        assertEquals(1, mic.releases)
        tag("close-side-chat").performClick()
        settle()
        assertEquals(2, mic.releases)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun theSessionBehindIsAwayForScreenReaders() = runTest {
        show()
        openFromMenu()
        timeline.assertDoesNotExist()
        tag("side-chat")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Side chat"))
            .performSemanticsAction(SemanticsActions.Dismiss)
        settle()
        timeline.assertIsDisplayed()
    }

    @Test
    fun aLostReplyLeavesOnlyTheNextQuestionAfterReconnect() = runTest {
        val fake = show()
        openFromMenu()
        val held = fake.hold("sideChats.send")
        askAside("Why?")
        fake.answerAside("side-1", "Because.")
        fake.drop()
        settle()
        held.complete(Unit)
        box().performTextInput("Next?")
        fake.connect()
        repeat(3) { settle() }
        box().assertTextContains("Next?")
        tag("send-side-chat").performClick()
        repeat(3) { settle() }
        assertEquals(
            listOf("Why?", "Next?"),
            fake.params("sideChats.send").map { it.getValue("text").jsonPrimitive.content },
        )
    }

    @Test
    fun aLostReplyIsCheckedInTheIndependentChat() = runTest {
        val fake = show { features = features + SIDE_CHAT_LIST }
        openFromMenu()
        val held = fake.hold("sideChats.send")
        askAside("Why?")
        val sent = fake.params("sideChats.send").single()
        fake.answerAside("side-1", "Because.")
        fake.drop()
        settle()
        held.complete(Unit)
        box().performTextInput("Follow up")
        fake.connect()
        repeat(3) { settle() }
        val reopened = fake.params("sideChats.open").last()
        assertEquals(sent.getValue("chat"), reopened.getValue("chat"))
        assertEquals(sent.getValue("key"), reopened.getValue("check"))
        box().assertTextContains("Follow up")
        assertEquals(1, fake.count("sideChats.send"))
    }

    @Test
    fun aFirstQuestionComesBackAfterClosingTheSheetWhileOffline() = runTest {
        val fake = show { features = features + SIDE_CHAT_LIST }
        openFromMenu()
        val stalled = fake.stall("sideChats.send")
        askAside("Which file should I open?")
        val sent = fake.params("sideChats.send").single()
        fake.drop()
        stalled.complete(Unit)
        settle()
        tag("close-side-chat").performClick()
        settle()
        fake.connect()
        repeat(3) { settle() }
        assertEquals(sent.getValue("key"), fake.params("sideChats.received").single()["key"])
        openFromMenu()
        box().assertTextContains("Which file should I open?")
        assertEquals(sent.getValue("chat"), fake.params("sideChats.open").last()["chat"])
        assertEquals(1, fake.count("sideChats.send"))
        tag("side-chat-menu").performClick()
        tag("switch-side-chat").performClick()
        repeat(3) { settle() }
        tag("draft-side-1").assertTextContains("Draft · Which file should I open?")
    }

    @Test
    fun aFailedQuestionComesBackIntoTheBox() = runTest {
        val fake = show()
        openFromMenu()
        fake.failNext("sideChats.send", "busy", "The agent is not ready.")
        askAside("Which port?")
        text("The agent is not ready.").assertIsDisplayed()
        box().assertTextContains("Which port?")
    }

    @Test
    fun anArchivedSessionClosesItAndALostConnectionDoesNot() = runTest {
        val fake = show()
        openFromMenu()
        fake.drop()
        settle()
        text("Not connected to test.").assertIsDisplayed()
        fake.connect()
        repeat(3) { settle() }
        tag("side-chat").assertIsDisplayed()
        fake.change(FakeMachine.session("s").sessionData { put("archivedAt", 5) })
        repeat(3) { settle() }
        tag("side-chat").assertDoesNotExist()
    }

    @Test
    fun itStaysWithItsSessionWhenAnotherOneIsOpened() = runTest {
        show { change(FakeMachine.session("other")) }
        openFromMenu()
        fun open(session: String) {
            sessions.selected.value = session
            shownSession.value = session
            repeat(3) { settle() }
        }
        open("other")
        tag("side-chat").assertDoesNotExist()
        menu()
        tag("session-side-chat").assertIsDisplayed()
        open("s")
        tag("side-chat").assertIsDisplayed()
    }

    @Test
    fun itIsOpenAgainAfterAndroidEndedTheAppAndStaysClosedWhenItWasClosed() = runTest {
        var saved by mutableStateOf(SaveableStateRegistry(null) { true })
        var running by mutableStateOf(true)
        around = {
            if (running) CompositionLocalProvider(LocalSaveableStateRegistry provides saved, it)
        }
        fun startAgain() {
            val left = compose.runOnIdle { saved.performSave().writtenAndRead() }
            running = false
            settle()
            tag("side-chat").assertDoesNotExist()
            saved = SaveableStateRegistry(left) { true }
            owner.value = Any()
            running = true
            repeat(3) { settle() }
        }
        show()
        openFromMenu()
        compose.onNodeWithTag("side-chat-top").performSemanticsAction(SemanticsActions.Expand)
        repeat(3) { settle() }
        val full = tag("side-chat").getBoundsInRoot()
        startAgain()
        tag("side-chat").assertIsDisplayed()
        assertEquals(full, tag("side-chat").getBoundsInRoot())
        tag("close-side-chat").performClick()
        repeat(3) { settle() }
        startAgain()
        tag("side-chat").assertDoesNotExist()
        await(hasTestTag("timeline"))
    }

    @Test
    fun theLockOfTheAppCoversIt() = runTest {
        val lock = (compose.activity.application as ScriptedApp).lock
        lock.confirm = { _, _, _ -> }
        lock.unavailable = { null }
        around = { LockGate(lock, it) }
        show()
        openFromMenu()
        compose.runOnIdle {
            lock.turn(true)
            lock.leaving()
            lock.shown()
        }
        settle()
        tag("app-lock").assertIsDisplayed()
        tag("side-chat").assertDoesNotExist()
        compose.onRoot().performTouchInput { click(topCenter + Offset(0f, dp(60))) }
        compose.runOnIdle { lock.unlocked() }
        settle()
        tag("app-lock").assertDoesNotExist()
        tag("side-chat").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun halfHighItStillHasRoomToAskOnAPhoneOnItsSide() = runTest {
        show()
        openFromMenu()
        tag("close-side-chat").assertIsDisplayed()
        box().assertIsDisplayed()
        tag("send-side-chat").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun inAWideWindowTheSheetIsNoWiderThanIsGoodToRead() = runTest {
        show()
        openFromMenu()
        tag("side-chat").assertWidthIsEqualTo(640.dp)
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp-420dpi")
    fun everythingFitsWithLargeText() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        val fake = show { sideChats.costsMore = true }
        openFromMenu()
        tag("close-side-chat").assertIsDisplayed()
        box().assertIsDisplayed()
        tag("send-side-chat").assertIsDisplayed()
        askAside("Which port?")
        fake.answerAside("side-1", "Port 4100.")
        repeat(3) { settle() }
        tag("side-chat-menu").assertIsDisplayed()
    }
}
