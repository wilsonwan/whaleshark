package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.ANSWER_ATTACHMENTS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask as wish
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

/** What waits in a project is answered in its chat. */
class MissionCardTest : MissionCardFixture() {
    private val chat = listOf(ask(1, "Build the shop"), say(2, "I begin."))

    @Test
    fun aPressOnAChoiceIsTheAnswer() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        settle()
        val one = card("one")
        tag(one).assertContentDescriptionEquals("Question from the thread The cart")
        assertTrue(tag(one).fetchSemanticsNode().config.contains(SemanticsProperties.Heading))
        assertEquals(
            LiveRegionMode.Polite,
            tag(one).fetchSemanticsNode().config.getOrNull(SemanticsProperties.LiveRegion),
        )
        assertTrue(top(one) > top("item-a2"))
        inCard(one, "card-thread").assertExists()
        assertEquals("Tea\nWith milk", heardOf(one, "pick-0"))
        rest()
        val gate = fake.stall("sessions.answer")
        inCard(one, "pick-0").performClick()
        settle()
        assertEquals("Sending the answer.", stateOf(one, "pick-0"))
        inCard(one, "pick-1").assertIsNotEnabled()
        gate.complete(Unit)
        rest()
        assertEquals(listOf(chosen("Tea")["answers"]), fake.answers("one").map { it["answers"] })
        assertEquals(
            "Question from the thread The cart: Tea or coffee? Answered: Tea",
            heardOf(one, "card-done"),
        )
        assertEquals("Collapsed", stateOf(one, "card-done"))
        press(one, "card-done")
        assertEquals("Expanded", stateOf(one, "card-done"))
        for (words in listOf("Coffee", "With milk")) assertTrue(words, inCardText(one, words))
        press(one, "card-open")
        assertEquals("one", sessions.selected.value)
    }

    @Test
    fun aPressThatComesTooEarlyDoesNothing() = runTest {
        val fake = open(chat)
        openChat()
        val (first, second) = listOf(card("one"), card("two"))
        slowly {
            fake.asks("one", "cart", tea)
            fake.asks("two", "pay", tea, at = now + 61_000)
            frames(12)
            inCard(first, "pick-0").performClick()
            frames(4)
            assertEquals("the card has just come", 0, fake.answers("one").size)
        }
        rest()
        inCard(first, "pick-0").performScrollTo()
        settle()
        slowly {
            inCard(first, "pick-0").performClick()
            inCard(first, "pick-0").performClick()
            frames(12)
            assertEquals("a press after the person scrolled", 1, fake.answers("one").size)
            inCard(first, "card-done").assertExists()
            inCard(second, "pick-0").performClick()
            frames(4)
            assertEquals("the card has just moved", 0, fake.answers("two").size)
        }
        rest()
        press(second, "pick-0")
        assertEquals(1, fake.answers("two").size)
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    fun ownWordsAreWrittenInTheCard() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        inCard(one, "written-0").assertDoesNotExist()
        press(one, "write-answer")
        inCard(one, "written-0").assertIsFocused().performTextInput("Water")
        inCard(one, "send-answer").performScrollTo()
        rest()
        press(one, "send-answer")
        val answer = fake.answers("one").single().getValue("answers").jsonArray.single()
        assertEquals("Water", answer.jsonObject.getValue("written").jsonPrimitive.content)
        assertTrue(heardOf(one, "card-done").endsWith("Answered: Water"))
    }

    @Test
    fun wordsGoToTheThreadWhenAChoiceIsPressedInstead() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        press(one, "write-answer")
        inCard(one, "written-0").performTextInput("Perhaps")
        rest()
        inCard(one, "pick-1").performScrollTo()
        rest()
        fake.failNext("sessions.answer", "internal", "The disk is full.")
        press(one, "pick-1")
        assertTrue(inCardText(one, "The answer could not be sent."))
        inCard(one, "written-0").assertTextContains("Perhaps")
        rest()
        press(one, "pick-1")
        settle()
        assertEquals(chosen("Coffee")["answers"], fake.answers("one").last()["answers"])
        assertEquals("Perhaps", app.drafts[DraftKey("m", "one")].text)
    }

    @Test
    fun severalQuestionsAreSentTogether() = runTest {
        val fake = open(chat)
        openChat()
        val colours = question("Which colours?", choice("Blue"), choice("Green"), multiple = true)
        val tone = question("How loud?", choice("Quiet"), written = false)
        fake.asks("one", "cart", questions(colours, tone))
        rest()
        val one = card("one")
        inCard(one, "send-answer").assertIsNotEnabled()
        inCard(one, "dismiss-request").assertDoesNotExist()
        for (option in listOf("option-0-0", "option-0-1", "option-1-0")) inCard(one, option)
            .performScrollTo()
            .performClick()
        rest()
        press(one, "send-answer")
        val answers = fake.answers("one").single().getValue("answers").jsonArray
        assertEquals(
            listOf(listOf("Blue", "Green"), listOf("Quiet")),
            answers.map { answer ->
                answer.jsonObject.getValue("chosen").jsonArray.map { it.jsonPrimitive.content }
            },
        )
        assertTrue(heardOf(one, "card-done").endsWith("2 questions answered"))
    }

    @Test
    fun aPermissionAndTrustLeaveNothing() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", command)
        rest()
        val one = card("one")
        tag(one).assertContentDescriptionEquals("Permission for The cart")
        assertTrue(inCardText(one, "pnpm deploy:preview"))
        press(one, "choice-0")
        rest()
        assertEquals(
            listOf("allow"),
            fake.answers("one").map { it.getValue("choice").jsonPrimitive.content },
        )
        gone(one)
        fake.asks("two", "pay", trust)
        rest()
        press(card("two"), "trust-folder")
        rest()
        assertEquals(JsonPrimitive(true), fake.answers("two").single()["trusted"])
        gone(card("two"))
    }

    @Test
    fun aSecretOpensItsSheet() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", secret)
        rest()
        press(card("one"), "give-secret")
        awaits { shows("provide-secret") }
        tag("cancel-secret").performScrollTo().performClick()
        settle()
        rest()
        press(card("one"), "decline-secret")
        rest()
        assertEquals(JsonNull, fake.answers("one").single()["value"])
        gone(card("one"))
    }

    @Test
    fun answeredOnAnotherDevice() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        fake.asks("two", "pay", command)
        settle()
        fake.elsewhere("one", chosen("Coffee"))
        fake.elsewhere(
            "two",
            buildJsonObject {
                put("kind", "approval")
                put("choice", "deny")
            },
        )
        rest()
        assertTrue(heardOf(card("one"), "card-done").endsWith("Answered: Coffee"))
        gone(card("two"))
        fake.asks("two", "pay", tea, seq = 200)
        settle()
        fake.elsewhere("two", dismissed, seq = 200)
        rest()
        assertTrue(heardOf(card("two", 200), "card-done").endsWith("Tea or coffee? Closed"))
    }

    @Test
    fun filesAreSentWithTheWords() = runTest {
        val fake =
            open(chat) {
                shop()
                features += ANSWER_ATTACHMENTS
                capabilities("images", "files")
            }
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        press(one, "write-answer")
        inCard(one, "attach").assertExists()
        val request = checkNotNull(sessions.composerFor("one", fake.epoch).request)
        compose.runOnIdle {
            request.attach(
                0,
                listOf(PickedFile("menu.pdf", 3, false) { "pdf".byteInputStream() }),
                emptyList(),
            )
        }
        awaits { !request.waitingForFiles }
        settle()
        assertTrue(inCardText(one, "menu.pdf"))
        inCard(one, "send-answer").performScrollTo()
        rest()
        press(one, "send-answer")
        awaits { fake.answers("one").isNotEmpty() }
        rest()
        val answer = fake.answers("one").single().getValue("answers").jsonArray.single()
        assertEquals(1, answer.jsonObject.getValue("attachments").jsonArray.size)
    }

    /** The server ends the question when the thread is resolved and when its turn is stopped. */
    @Test
    fun aQuestionThatEndsWithTheTurnIsClosed() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        press(one, "write-answer")
        inCard(one, "written-0").performTextInput("Half")
        fake.withdraws("one", tea)
        rest()
        assertTrue(heardOf(one, "card-done").endsWith("Tea or coffee? Closed"))
        inCard(one, "pick-0").assertDoesNotExist()
        assertEquals(0, fake.answers("one").size)
        assertEquals("Half", app.drafts[DraftKey("m", "one")].text)
    }

    @Test
    fun oneRequestAfterTheOther() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        fake.asks("one", "cart", questions(question("And milk?")), seq = 110, at = now + 90_000)
        settle()
        inCard(card("one", 110), "written-0").assertExists()
        inCard(card("one"), "pick-0").assertDoesNotExist()
    }

    @Test
    fun theComputerRefusesOrIsAway() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        fake.asks("two", "pay", secret)
        rest()
        val one = card("one")
        fake.disconnect(MachineState.Idle)
        rest()
        assertTrue(inCardText(one, "Tea or coffee?"))
        inCard(one, "pick-0").assertIsNotEnabled()
        inCard(one, "card-later").assertDoesNotExist()
        fake.connect()
        rest()
        val lost = fake.stall("sessions.answer")
        inCard(one, "pick-0").performScrollTo()
        rest()
        inCard(one, "pick-0").performClick()
        settle()
        fake.disconnect(MachineState.Idle)
        rest()
        assertTrue(inCardText(one, LOST_ANSWER))
        lost.complete(Unit)
        fake.connect()
        rest()
        assertEquals("nothing is sent again by itself", 1, fake.answers("one").size)
        press(one, "pick-0")
        assertEquals(2, fake.answers("one").size)
        inCard(one, "card-done").assertExists()
    }

    @Test
    fun whatCannotBeReadOffersTheThread() = runTest {
        val fake = open(chat)
        openChat()
        fake.failNext("timeline.fetch", "internal", "The disk is full.")
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        assertTrue(inCardText(one, "The disk is full."))
        inCard(one, "card-open").assertExists()
        press(one, "retry-request")
        inCard(one, "pick-0").assertExists()
        fake.asks("two", "pay", buildJsonObject { put("kind", "riddle") })
        rest()
        assertTrue(inCardText(card("two"), NEWER_REQUEST))
        inCard(card("two"), "retry-request").assertDoesNotExist()
    }

    @Test
    fun laterPutsItAwayWithoutACall() = runTest {
        cardStore = KeptCards(backgroundScope, app).also { it.load() }
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        fake.asks("two", "pay", command)
        rest()
        val before = fake.calls.count { it.method == "sessions.answer" }
        press(card("one"), "card-later")
        inCard(card("two"), "card-later").performScrollTo()
        rest()
        press(card("two"), "card-later")
        assertEquals("Later: Tea or coffee?", heardOf(card("one"), "card-put-away"))
        inCard(card("one"), "card-put-away").assertHeightIsAtLeast(48.dp)
        compose.activityRule.scenario.recreate()
        rest()
        inCard(card("one"), "card-put-away").assertExists()
        assertEquals(before, fake.calls.count { it.method == "sessions.answer" })
        press(card("one"), "card-put-away")
        inCard(card("one"), "pick-0").assertExists()
        rest()
        press(card("one"), "card-later")
        fake.elsewhere("one", chosen("Tea"))
        fake.elsewhere(
            "two",
            buildJsonObject {
                put("kind", "approval")
                put("choice", "deny")
            },
        )
        rest()
        assertTrue(heardOf(card("one"), "card-done").endsWith("Answered: Tea"))
        gone(card("two"))
        fake.asks("one", "cart", tea, seq = 200, at = now + 90_000)
        settle()
        inCard(card("one", 200), "pick-0").assertExists()
        val stored = app.getSharedPreferences("chat-cards", 0)
        compose.waitUntil(5000) { stored.all.size == 1 && "200" in stored.all.values.toString() }
        for (word in listOf("Tea", "milk", "deploy", "cart ")) assertFalse(
            stored.all.toString(),
            word in stored.all.toString(),
        )
    }

    @Test
    @Config(qualifiers = "w400dp-h1200dp")
    fun aMoveBelowAnAnswerTakesNeitherThePressNorTheFocus() = runTest {
        val fake = open(chat)
        openChat()
        val one = card("one")
        fake.asks("one", "cart", tea, at = now + 2500)
        rest()
        fake.change(member("chat", state = "working"))
        settle()
        fake.publish("chat", ask(3, "How do things stand?"), lists(4, cart))
        rest()
        tag("message").performClick().performTextInput("Half a thought")
        assertTrue(top(one) < top("item-u3"))
        slowly {
            fake.change(member("chat"))
            frames(12)
            assertTrue(top(one) > top("item-a4"))
            inCard(one, "pick-0").performClick()
            frames(4)
            assertTrue(fake.answers("one").isEmpty())
        }
        rest()
        tag("message").assertIsFocused().assertTextContains("Half a thought")
        assertNull(tag(one).fetchSemanticsNode().config.getOrNull(SemanticsProperties.LiveRegion))
        press(one, "pick-0")
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    @Config(qualifiers = "w400dp-h1200dp")
    fun aCardThatIsAnsweredBelowAnAnswerStaysThere() = runTest {
        val io = StandardTestDispatcher(testScheduler)
        suspend fun loadCards() = KeptCards(backgroundScope, app, io).also { it.load() }
        cardStore = loadCards()
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea, at = now + 2500)
        settle()
        val one = card("one")
        fake.publish("chat", ask(3, "How do things stand?"), lists(4, cart))
        rest()
        fun assertStands() {
            assertTrue(top("item-a4") < top(one))
            if (shows("item-u5")) assertTrue(top(one) < top("item-u5"))
        }
        assertStands()
        press(one, "card-later")
        assertEquals(4L, cardStore.on("m", "chat").single().told)
        rest()
        press(one, "card-put-away")
        assertEquals(4L, cardStore.on("m", "chat").single().told)
        rest()
        press(one, "pick-0")
        inCard(one, "card-done").assertExists()
        assertStands()
        fake.publish("chat", ask(5, "And now?"), lists(6, cart), news(7, "It asks.", cart))
        rest()
        tag("item-u5").assertExists()
        assertStands()
        compose.activityRule.scenario.recreate()
        rest()
        tag("item-u5").assertExists()
        assertStands()
        cardStore = loadCards()
        assertEquals(4L, cardStore.on("m", "chat").single().told)
        val before = appRun
        try {
            endApp()
            rest()
            assertSame(cardStore, sessions.cards.chat?.book?.kept)
            assertTrue(heardOf(one, "card-done").endsWith("Answered: Tea"))
            tag("item-u5").assertExists()
            assertStands()
        } finally {
            appRun = before
        }
    }

    @Test
    @Config(qualifiers = "w400dp-h1200dp")
    fun aCardInWhichThePersonWritesStaysWhereItIs() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea, at = now + 2500)
        fake.asks("two", "pay", tea, at = now + 2600)
        rest()
        val (one, two) = listOf(card("one"), card("two"))
        press(one, "write-answer")
        inCard(one, "written-0").assertIsFocused().performTextInput("Water")
        fake.publish("chat", ask(3, "How do things stand?"), lists(4, cart, pay))
        rest()
        inCard(one, "written-0").assertIsFocused().assertTextContains("Water")
        assertTrue(top(one) < top("item-u3"))
        assertTrue("the other one moves", top(two) > top("item-a4"))
        press(one, "send-answer")
        rest()
        assertTrue(heardOf(one, "card-done").endsWith("Answered: Water"))
        fake.publish("chat", ask(5, "Good."))
        rest()
        assertTrue(top(one) < top("item-u3"))
    }

    @Test
    fun aLongAnswerLeavesTheCardBeingWrittenInOnTheScreen() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea, at = now + 2500)
        rest()
        val one = card("one")
        press(one, "write-answer")
        val field = inCard(one, "written-0")
        field.assertIsFocused().performTextInput("Water")
        fake.publish(
            "chat",
            ask(3, "How do things stand?"),
            lists(4, cart),
            say(5, "A long list follows.\n".repeat(80)),
        )
        rest()
        field.assertIsDisplayed().assertIsFocused().assertTextContains("Water")
        assertEquals(0L, cardStore.on("m", "chat").single().told)
    }

    @Test
    @Config(qualifiers = "w400dp-h1200dp")
    fun aCardMovesWithTheNextChangeAfterThePersonWroteInIt() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea, at = now + 2500)
        rest()
        val one = card("one")
        press(one, "write-answer")
        fake.publish("chat", ask(3, "How do things stand?"), lists(4, cart))
        rest()
        tag("message").performClick()
        rest()
        assertTrue(top(one) < top("item-u3"))
        fake.publish("chat", ask(5, "Good."))
        rest()
        assertTrue(top(one) > top("item-a4"))
    }

    @Test
    fun aQuestionFromBeforeIsReadOnceItsRowIsThere() = runTest {
        cardStore.keep(
            "m",
            "chat",
            listOf(
                KeptCard("r-one-100", "one", now + 1500, 100, id("cart"), question = true),
                KeptCard("r-gone", "two", now + 1600, 7, id("pay"), question = true),
            ),
        )
        val fake = open(chat, others = mapOf("one" to listOf(answered("one", 100)))) { shop() }
        openChat()
        rest()
        assertTrue(heardOf(card("one"), "card-done").endsWith("Answered: Tea"))
        gone("card-two-r-gone")
        assertEquals(1, cardStore.on("m", "chat").size)
        val reads = fake.calls.count { it.method == "timeline.fetch" }
        go("back")
        openChat()
        rest()
        inCard(card("one"), "card-done").assertExists()
        assertEquals(reads, fake.calls.count { it.method == "timeline.fetch" })
    }

    private fun answered(name: String, seq: Int) = buildJsonObject {
        put("kind", "request")
        put("id", "q-$seq")
        put("seq", seq)
        put("rev", seq + 1)
        put("time", now + 1500)
        put("request", "r-$name-$seq")
        put("outcome", "answered")
        put("details", tea)
        put("answers", chosen("Tea").getValue("answers"))
    }

    @Test
    fun theCoordinatorAsks() = runTest {
        val fake = open(chat)
        openChat()
        assertEquals("a chat without an ask reads no project", 0, fake.reads())
        val colours =
            wish("blue", "Which blue?", choices = listOf("Dark", "Light"), at = now + 2100)
        fake.wants(colours)
        settle()
        compose.mainClock.advanceTimeBy(300)
        pass(300)
        rest()
        assertEquals(1, fake.reads())
        val blue = askCard("blue")
        tag(blue).assertContentDescriptionEquals("The coordinator asks")
        press(blue, "ask-choice-${id("blue")}-1")
        assertEquals(
            listOf(JsonPrimitive("Light")),
            fake.said().map { it["text"] },
        )
        pass(1000)
        rest()
        gone(blue)
        val look =
            wish(
                "page",
                "The first page",
                look = true,
                part = "cart",
                at = now + 2200,
                blocks = false,
            )
        fake.wants(look, colours)
        settle()
        pass(300)
        rest()
        inCard(askCard("page"), "ask-look-${id("page")}").assertExists()
        tag("ask-words-${id("page")}").assertExists()
        press(askCard("page"), "card-later")
        assertEquals("Later: The first page", heardOf(askCard("page"), "card-put-away"))
        fake.wants(colours)
        pass(1000)
        rest()
        gone(askCard("page"))
    }

    @Test
    @Config(qualifiers = "w400dp-h1200dp")
    fun aQuestionAboutADeletedConversationKeepsItsPlaceAndDraftAtZero() = runTest {
        val at = now + 2100
        val key = id("address")
        val address = wish("address", "Which address?", part = "mail", at = at)
        val later = KeptCard(key, null, at, thread = id("mail"), away = true)
        cardStore.keep("m", "chat", listOf(later))
        val fake = open(chat, threads = listOf(thread("mail", mail.second, "resolved")))
        suspend fun show(vararg counted: JsonObject) {
            val row =
                fake.missions.add(
                    "shop",
                    "New shop",
                    session = "chat",
                    parts = listOf(part("mail", mail.second, "working")),
                    asks = listOf(address, *counted),
                    needsYou = counted.size,
                )
            fake.change(row.sessionData { put("hasAsks", true) })
            rest()
        }
        show()
        openChat()
        rest()
        val card = askCard("address")
        press(card, "card-put-away")
        rest()
        show(wish("price", "Which price?", at = at + 1))
        tag(askCard("price")).assertExists()
        val field = inCard(card, "ask-words-$key")
        field.performTextInput("The office")
        show()
        gone(askCard("price"))
        field.assertTextContains("The office")
        assertEquals("", app.drafts[DraftKey("m", "chat")].text)
        press(card, "ask-send-$key")
        assertEquals(JsonPrimitive("The office"), fake.said().single()["text"])
    }

    @Test
    fun aSubagentAndASessionWithoutAThread() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("helper", null, tea, parent = "one")
        fake.asks("stray", null, tea, at = now + 70_000)
        rest()
        tag(card("helper")).assertContentDescriptionEquals("Question from the thread The cart")
        inCard(card("helper"), "asked-by-helper").assertExists()
        tag(card("stray")).assertContentDescriptionEquals("Question from the session Session stray")
        inCard(card("stray"), "session-line-stray").assertExists()
        press(card("stray"), "pick-0")
        assertEquals(1, fake.answers("stray").size)
        press(card("helper"), "card-open")
        assertEquals("helper", sessions.selected.value)
    }

    @Test
    fun theOwnRequestOfTheCoordinatorHasNoCard() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("chat", null, tea)
        rest()
        gone(card("chat"))
        tag("request").assertExists()
    }

    @Test
    fun anArchivedProjectShowsOnlyWhatWasAnswered() = runTest {
        cardStore.keep(
            "m",
            "chat",
            listOf(KeptCard("r-one-100", "one", now + 1500, 100, id("cart"), question = true)),
        )
        val fake =
            open(chat, others = mapOf("one" to listOf(answered("one", 100)))) {
                shop(archivedAt = 5)
            }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}")
        fake.asks("two", "pay", tea)
        rest()
        gone(card("two"))
        inCard(card("one"), "card-done").assertExists()
    }

    @Test
    fun theSameRequestInTheOverviewAndTheThread() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        press(card("one"), "write-answer")
        inCard(card("one"), "written-0").performTextInput("Wat")
        settle()
        go("project-overview")
        rest()
        compose
            .onNode(hasTestTag("written-0") and hasAnyAncestor(hasTestTag("request")))
            .assertTextContains("Wat")
        go("back")
        rest()
        inCard(card("one"), "written-0").assertTextContains("Wat")
        rest()
        press(card("one"), "card-open")
        compose
            .onNode(hasTestTag("written-0") and hasAnyAncestor(hasTestTag("request")))
            .performTextReplacement("Water")
        go("back")
        rest()
        inCard(card("one"), "written-0").assertTextContains("Water")
        inCard(card("one"), "send-answer").performScrollTo()
        rest()
        press(card("one"), "send-answer")
        assertEquals(1, fake.answers("one").size)
    }

    private val panel = "request"

    private fun labels(answer: JsonObject) =
        answer.getValue("answers").jsonArray.map { one ->
            one.jsonObject.getValue("chosen").jsonArray.map { it.jsonPrimitive.content }
        }

    private fun FakeMachine.chosenIn(name: String) = answers(name).map(::labels)

    private fun onePress(leave: TestScope.() -> Unit) = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        leave()
        rest()
        tag("question-0").assertContentDescriptionEquals("Tea or coffee?")
        inCard(panel, "send-answer").assertDoesNotExist()
        assertEquals("Tea\nWith milk", heardOf(panel, "pick-0"))
        val gate = fake.stall("sessions.answer")
        inCard(panel, "pick-0").performClick()
        inCard(panel, "pick-0").performClick()
        settle()
        assertEquals("Sending the answer.", stateOf(panel, "pick-0"))
        for (other in listOf("pick-1", "write-answer", "dismiss-request")) inCard(panel, other)
            .assertIsNotEnabled()
        gate.complete(Unit)
        rest()
        gone(panel)
        assertEquals(listOf(listOf(listOf("Tea"))), fake.chosenIn("one"))
    }

    @Test fun onePressAnswersOnThePageOfAThread() = onePress { press(card("one"), "card-open") }

    @Test fun onePressAnswersInTheOverview() = onePress { go("project-overview") }

    @Test
    fun onePressAnswersTheCoordinatorAndASubagent() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("chat", null, tea)
        rest()
        press(panel, "pick-1")
        rest()
        assertEquals(listOf(listOf(listOf("Coffee"))), fake.chosenIn("chat"))
        fake.asks("helper", null, tea, parent = "one")
        rest()
        press(card("helper"), "card-open")
        assertEquals("helper", sessions.selected.value)
        rest()
        press(panel, "pick-0")
        assertEquals(listOf(listOf(listOf("Tea"))), fake.chosenIn("helper"))
    }

    private fun choiceNamed(words: String) =
        compose.onNode(
            hasTestTag("pick-0") and
                hasContentDescription(words) and
                hasAnyAncestor(hasTestTag(panel))
        )

    @Test
    fun aPanelThatHasJustComeOrMovedTakesNoPress() = runTest {
        val fake = open(chat)
        openChat()
        val blue = questions(question("Which blue?", choice("Dark"), choice("Light")))
        fake.asks("one", "cart", tea)
        fake.asks("two", "pay", blue, at = now + 61_000)
        rest()
        slowly {
            tap("project-overview")
            repeat(60) { if (!shows("question-0")) frames(1) }
            frames(4)
            choiceNamed("Tea\nWith milk").performClick()
            frames(4)
            assertEquals("the panel has just come", 0, fake.answers("one").size)
        }
        tag("overview-list").performScrollToIndex(1)
        rest()
        val before = choiceNamed("Dark").fetchSemanticsNode().boundsInRoot.top
        slowly {
            choiceNamed("Tea\nWith milk").performClick()
            frames(12)
            assertEquals("a press after a while", 1, fake.answers("one").size)
            val after = choiceNamed("Dark").fetchSemanticsNode().boundsInRoot.top
            assertTrue("$after is above $before", after < before)
            choiceNamed("Dark").performClick()
            frames(4)
            assertEquals("the panel has just moved", 0, fake.answers("two").size)
        }
        rest()
        choiceNamed("Dark").performClick()
        settle()
        assertEquals(listOf(listOf(listOf("Dark"))), fake.chosenIn("two"))
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    fun choicesThatAreReadLateTakeNoPressAtOnce() = runTest {
        val fake = open(chat)
        openChat()
        go("project-overview")
        rest()
        val gate = fake.stall("timeline.fetch")
        fake.asks("one", "cart", tea)
        rest()
        tag(panel).assertExists()
        slowly {
            gate.complete(Unit)
            repeat(60) { if (!shows("question-0")) frames(1) }
            inCard(panel, "pick-0").performClick()
            frames(4)
            assertEquals(0, fake.answers("one").size)
        }
        rest()
        press(panel, "pick-0")
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    fun aPanelThatWasFoldedWaitsAgain() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        go("project-overview")
        rest()
        tap("request-top")
        settle()
        gone(panel)
        slowly {
            tap("request-line")
            frames(6)
            inCard(panel, "pick-0").performClick()
            frames(4)
            assertEquals(0, fake.answers("one").size)
        }
        rest()
        press(panel, "pick-0")
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    fun aRefusedChoiceCanBePressedAgainInThePanel() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        press(card("one"), "card-open")
        rest()
        press(panel, "write-answer")
        inCard(panel, "written-0").performTextInput("Perhaps")
        rest()
        fake.failNext("sessions.answer", "internal", "The disk is full.")
        inCard(panel, "pick-1").performScrollTo()
        press(panel, "pick-1")
        rest()
        assertTrue(inCardText(panel, "The answer could not be sent."))
        inCard(panel, "written-0").assertTextContains("Perhaps")
        assertEquals("nothing is sent again by itself", 1, fake.answers("one").size)
        inCard(panel, "pick-1").performScrollTo()
        press(panel, "pick-1")
        rest()
        assertEquals(List(2) { listOf(listOf("Coffee")) }, fake.chosenIn("one"))
        assertEquals("Perhaps", app.drafts[DraftKey("m", "one")].text)
    }

    @Test
    fun ownWordsInThePanelHaveSendBesideDismiss() = runTest {
        val fake = open(chat)
        openChat()
        fake.asks("one", "cart", tea)
        fake.asks("two", "pay", questions(question("And milk?")), at = now + 61_000)
        rest()
        press(card("one"), "card-open")
        rest()
        val marked = checkNotNull(sessions.composerFor("one", fake.epoch).request)
        compose.runOnIdle { marked.update(0) { it.choose("Tea", false) } }
        settle()
        inCard(panel, "written-0").assertDoesNotExist()
        val dismiss = inCard(panel, "dismiss-request").getBoundsInRoot()
        press(panel, "write-answer")
        inCard(panel, "written-0").assertIsFocused()
        assertEquals(dismiss, inCard(panel, "dismiss-request").getBoundsInRoot())
        inCard(panel, "send-answer").assertIsNotEnabled()
        inCard(panel, "written-0").performTextInput("Water")
        settle()
        press(panel, "send-answer")
        rest()
        val answer = fake.answers("one").single().getValue("answers").jsonArray.single()
        assertEquals("Water", answer.jsonObject.getValue("written").jsonPrimitive.content)
        assertEquals(listOf(listOf(emptyList<String>())), fake.chosenIn("one"))
        go("back")
        rest()
        press(card("two"), "card-open")
        rest()
        inCard(panel, "written-0").assertIsNotFocused()
        inCard(panel, "send-answer").assertIsNotEnabled()
        inCard(panel, "write-answer").assertDoesNotExist()
    }

    private val easy = "Easy to see"
    private val advised = "Green\nRecommended\n$easy"

    private fun shown(within: String, text: String) =
        compose
            .onAllNodes(
                hasText(text) and hasAnyAncestor(hasTestTag(within)),
                useUnmergedTree = true,
            )
            .fetchSemanticsNodes()
            .size

    @Test
    fun theAdvisedChoiceOfAQuestionHasAMark() = runTest {
        val fake = open(chat)
        openChat()
        val green = "Green (recommended)"
        val colour =
            question("Which colour?", choice(green, easy), choice("(Recommended)"), choice("Blue"))
        fake.asks("one", "cart", questions(colour))
        rest()
        val one = card("one")
        fun marked(within: String) {
            assertEquals(advised, heardOf(within, "pick-0"))
            assertEquals("(Recommended)", heardOf(within, "pick-1"))
            assertEquals("Blue", heardOf(within, "pick-2"))
        }
        marked(one)
        press(one, "card-open")
        rest()
        marked(panel)
        go("back")
        rest()
        go("project-overview")
        rest()
        marked(panel)
        press(panel, "pick-0")
        rest()
        assertEquals(listOf(listOf(listOf(green))), fake.chosenIn("one"))
        go("back")
        rest()
        assertTrue(heardOf(one, "card-done").endsWith("Which colour? Answered: Green"))
        press(one, "card-done")
        assertEquals(1, shown(one, "Recommended"))
        assertEquals(1, shown(one, "(Recommended)"))
    }

    @Test
    fun theAdvisedChoicesOfSeveralQuestionsHaveAMark() = runTest {
        val fake = open(chat)
        openChat()
        val colours =
            question(
                "Which colours?",
                choice("Green (Recommended)", easy),
                choice("Blue"),
                multiple = true,
            )
        val tone = question("How loud?", choice("Quiet(RECOMMENDED) "), written = false)
        fake.asks("one", "cart", questions(colours, tone))
        rest()
        fun marked(within: String) {
            assertEquals(advised, heardOf(within, "option-0-0"))
            assertEquals("Blue", heardOf(within, "option-0-1"))
            assertEquals("Quiet\nRecommended", heardOf(within, "option-1-0"))
            assertEquals(1, shown(within, "Green"))
            assertEquals(2, shown(within, "Recommended"))
        }
        marked(card("one"))
        go("project-overview")
        rest()
        marked(panel)
        go("back")
        rest()
        press(card("one"), "card-open")
        rest()
        marked(panel)
        for (option in listOf("option-0-0", "option-1-0")) {
            inCard(panel, option).performScrollTo()
            press(panel, option)
        }
        press(panel, "send-answer")
        rest()
        assertEquals(
            listOf(listOf(listOf("Green (Recommended)"), listOf("Quiet(RECOMMENDED) "))),
            fake.chosenIn("one"),
        )
    }

    @Test
    fun theAdvisedChoiceOfTheCoordinatorHasAMark() = runTest {
        val fake = open(chat)
        openChat()
        fun blue(name: String) =
            wish(name, "Which blue?", choices = listOf("Dark (Recommended)", "Light"), at = now)
        fun first(name: String) = "ask-choice-${id(name)}-0"
        fake.wants(blue("here"))
        settle()
        pass(1000)
        rest()
        assertEquals("Dark\nRecommended", heardOf(askCard("here"), first("here")))
        press(askCard("here"), first("here"))
        fake.wants(blue("there"))
        settle()
        go("project-overview")
        pass(1000)
        rest()
        tag(first("there")).assert(hasText("Dark")).assert(hasText("Recommended")).performClick()
        settle()
        assertEquals(
            List(2) { JsonPrimitive("Dark (Recommended)") },
            fake.said().map { it["text"] },
        )
    }

    @Test
    fun theAdviceIsTakenOutOfTheEndOfALabel() {
        fun words(label: String) = choiceWords(label).let { it.label to it.advised }
        assertEquals("Green" to true, words("Green (Recommended)"))
        assertEquals("Green" to true, words("Green(RECOMMENDED)  "))
        assertEquals("(Recommended) Green" to false, words("(Recommended) Green"))
        assertEquals("Green, recommended" to false, words("Green, recommended"))
        assertEquals(" (recommended)" to false, words(" (recommended)"))
        assertEquals("" to false, words(""))
    }
}
