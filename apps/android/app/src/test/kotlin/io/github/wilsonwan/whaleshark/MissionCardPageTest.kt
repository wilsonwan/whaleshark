@file:OptIn(InternalComposeTracingApi::class)

package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlin.math.abs
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

/** The cards on the page of the chat: what is read stays, and what is on the screen is told. */
class MissionCardPageTest : MissionCardFixture() {
    private val composed = mutableMapOf<String, Int>()

    @After
    fun stop() {
        Composer.setTracer(null)
    }

    private fun trace() {
        composed.clear()
        Composer.setTracer(
            object : CompositionTracer {
                override fun isTraceInProgress() = true

                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    val name = info.substringBefore(' ').substringAfterLast('.')
                    if (info.startsWith("io.github.wilsonwan")) composed.merge(name, 1, Int::plus)
                }

                override fun traceEventEnd() = Unit
            }
        )
    }

    private fun assertStays(before: Float, name: String) =
        assertTrue("$name was at $before and is at ${top(name)}", abs(before - top(name)) <= 1f)

    private fun bottom(name: String) = tag(name).fetchSemanticsNode().boundsInRoot.bottom

    @Test
    fun theEndStaysTheEndAndWhatIsReadStays() = runTest {
        val fake = open(talk(40))
        openChat()
        awaits { shows("item-a40") }
        fake.asks("one", "cart", tea)
        settle()
        tag(card("one")).assertIsDisplayed()
        assertTrue(bottom(card("one")) <= bottom("timeline") + 1)
        tag("timeline").performTouchInput { swipeDown(startY = centerY, endY = bottom, 400) }
        rest()
        find("item-a30")
        val before = top("item-a30")
        fake.asks("two", "pay", tea, at = now + 70_000)
        settle()
        assertStays(before, "item-a30")
        fake.elsewhere("one", chosen("Tea"))
        fake.elsewhere("two", chosen("Tea"))
        rest()
        assertStays(before, "item-a30")
    }

    @Test
    fun aCardAboveThatShrinksMovesNothing() = runTest {
        val fake = open(talk(12))
        openChat()
        fake.asks("one", "cart", tea, at = now + 12_500)
        settle()
        for (item in talk(30, from = 13)) fake.publish("chat", item)
        settle()
        find("item-a14")
        tag("timeline").performTouchInput { swipeUp(startY = centerY, endY = centerY - 200, 400) }
        rest()
        val seen = (13..42).map { "item-a$it" }.first { shows(it) && top(it) > 300 }
        val before = top(seen)
        fake.elsewhere("one", chosen("Tea"))
        rest()
        assertStays(before, seen)
    }

    @Test
    fun aCardOnTheScreenKeepsItsPlaceWhenItMovesToItsNews() = runTest {
        val fake = open(talk(20))
        openChat()
        awaits { shows("item-a20") }
        fake.asks("one", "cart", tea, at = now + 20_500)
        settle()
        for (item in talk(20, from = 22)) fake.publish("chat", item)
        settle()
        val one = card("one")
        find(one)
        tag("timeline").performTouchInput { swipeUp(startY = centerY, endY = centerY - 100, 400) }
        rest()
        val before = top(one)
        fake.publish(
            "chat",
            news(43, "The cart asks.", cart),
            say(44, "The cart needs you."),
            *talk(15, from = 45).toTypedArray(),
        )
        settle()
        tag(one).assertExists()
        assertTrue("$before ${top(one)}", abs(before - top(one)) <= 40f)
    }

    /** The coordinator names the thread of the card in an answer and then ends its turn. */
    private suspend fun TestScope.answersWithList(
        fake: FakeMachine,
        seq: Int,
        state: String = "working",
        before: suspend () -> Unit,
    ) {
        fake.change(member("chat", state = state))
        settle()
        fake.publish("chat", ask(seq, "How do things stand?"), lists(seq + 1, cart))
        settle()
        before()
        fake.change(member("chat"))
        settle()
    }

    @Test
    fun aCardThatGoesBelowAnAnswerIsSeenAtTheEnd() = runTest {
        val fake = open(talk(40))
        openChat()
        awaits { shows("item-a40") }
        val one = card("one")
        fake.asks("one", "cart", tea, at = now + 10_500)
        settle()
        answersWithList(fake, 41) {
            tag("item-a42").assertIsDisplayed()
            tag(one).assertDoesNotExist()
        }
        tag(one).assertIsDisplayed()
        assertTrue(top(one) > top("item-a42"))
        assertTrue(bottom(one) <= bottom("timeline") + 1)
        inCard(one, "card-thread").assertExists()
        assertNull(
            "it is not new",
            tag(one).fetchSemanticsNode().config.getOrNull(SemanticsProperties.LiveRegion),
        )
        rest()
        press(one, "pick-0")
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun aHighCardBelowAnAnswerShowsItsTopAtTheEnd() = runTest {
        val fake = open(talk(40))
        openChat()
        awaits { shows("item-a40") }
        val one = card("one")
        fake.asks("one", "cart", tea, at = now + 10_500)
        settle()
        answersWithList(fake, 41, state = "needs-you") { tag(one).assertDoesNotExist() }
        assertHighCardAtTop(one)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun aHighCardShowsItsTopWhenAStepFollowsTheAnswer() = runTest {
        app.phone.projectSteps(true)
        val fake = open(talk(40))
        openChat()
        awaits { shows("item-a40") }
        val one = card("one")
        fake.asks("one", "cart", tea, at = now + 10_500)
        settle()
        answersWithList(fake, 41) {
            fake.publish("chat", step(43))
            settle()
            tag("steps").assertIsDisplayed()
            tag(one).assertDoesNotExist()
        }
        rest()
        assertHighCardAtTop(one)
        tag("own-message").assertDoesNotExist()
        go("jump-latest")
        tag("steps").assertIsDisplayed()
        assertTrue(top(one) < top("steps"))
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun aCardBelowAnAnswerShowsItsTopWhenTheChoicesArriveLate() = runTest {
        val fake = open(talk(40))
        openChat()
        awaits { shows("item-a40") }
        val one = card("one")
        val details = fake.stall("timeline.fetch")
        try {
            fake.asks("one", "cart", tea, at = now + 10_500)
            settle()
            answersWithList(fake, 41) { tag(one).assertDoesNotExist() }
            tag(one).assertIsDisplayed()
            inCard(one, "pick-0").assertDoesNotExist()
        } finally {
            details.complete(Unit)
        }
        rest()
        inCard(one, "pick-0").assertExists()
        assertHighCardAtTop(one)
    }

    private fun assertHighCardAtTop(one: String) {
        val card = tag(one).getUnclippedBoundsInRoot()
        val page = tag("timeline").getUnclippedBoundsInRoot()
        assertTrue("$card on $page", card.bottom > page.bottom)
        assertTrue("$card on $page", card.top - page.top in 0.dp..24.dp)
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land")
    fun aTurnedPhoneLeavesRoomToWriteBelowAnAnswer() = runTest {
        val fake = open(talk(40))
        openChat()
        awaits { shows("item-a40") }
        val one = card("one")
        fake.asks("one", "cart", tea, at = now + 10_500)
        settle()
        answersWithList(fake, 41) { tag(one).assertDoesNotExist() }
        rest()
        assertHighCardAtTop(one)
        tag("jump-latest").assertIsDisplayed()
        tag("own-message").assertDoesNotExist()
        tag("timeline").performScrollToKey("a23")
        rest()
        tag("own-message").assertIsDisplayed()
        tag("timeline").performScrollToKey(one)
        inCard(one, "write-answer").performScrollTo()
        rest()
        tag("own-message").assertDoesNotExist()
        press(one, "write-answer")
        inCard(one, "written-0").assertIsFocused().performTextInput("Water")
    }

    /** Opens a chat with a card in its middle and shows that. */
    private suspend fun TestScope.openAtCard(): FakeMachine {
        val fake = open(talk(20))
        openChat()
        awaits { shows("item-a20") }
        fake.asks("one", "cart", tea, at = now + 20_500)
        settle()
        for (item in talk(20, from = 22)) fake.publish("chat", item)
        settle()
        find(card("one"))
        rest()
        return fake
    }

    private fun onPage() =
        (1..41).map { "item-a$it" }.filter { shows(it) && top(it) > top("timeline") }

    @Test
    fun theTextStaysWhenACardOnTheScreenGoesBelowAnAnswer() = runTest {
        val fake = openAtCard()
        val one = card("one")
        tag("timeline").performTouchInput { swipeDown(startY = centerY, endY = centerY + 150, 400) }
        rest()
        val read = onPage().first { top(it) < top(one) }
        val before = top(read)
        answersWithList(fake, 42) {
            tag(one).assertIsDisplayed()
            assertStays(before, read)
        }
        tag(one).assertDoesNotExist()
        assertStays(before, read)
        find(one)
        assertTrue(top(one) > top("item-a43"))
    }

    @Test
    fun theTextStaysWhenTheFirstRowOnTheScreenGoesBelowAnAnswer() = runTest {
        val fake = openAtCard()
        val one = card("one")
        val over = top(one) - top("timeline") + 60
        tag("timeline").performTouchInput {
            down(center)
            moveBy(Offset(0f, -viewConfiguration.touchSlop))
            moveBy(Offset(0f, -over))
            advanceEventTime(200)
            up()
        }
        rest()
        val first = tag(one).fetchSemanticsNode().positionInRoot.y
        assertTrue("the card is cut", first < top("timeline"))
        val read = onPage().first { top(it) >= bottom(one) }
        val before = top(read)
        answersWithList(fake, 42) { tag(one).assertExists() }
        tag(one).assertDoesNotExist()
        assertStays(before, read)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun aCardThatFillsTheScreenLeavesTheTextAroundIt() = runTest {
        val fake = openAtCard()
        val one = card("one")
        answersWithList(fake, 42) { tag(one).assertExists() }
        tag(one).assertDoesNotExist()
        assertTrue(onPage().toString(), listOf("item-a20", "item-a22").any(::shows))
    }

    @Test
    fun aCardOfAThreadGoesBelowTheSentenceAboutItsNews() = runTest {
        val fake = open(talk(3))
        openChat()
        fake.asks("one", "cart", tea, at = now + 3500)
        settle()
        assertTrue(top(card("one")) > top("item-a3"))
        fake.publish("chat", ask(4, "How is it going?"))
        settle()
        find("item-u4")
        assertTrue(top("item-u4") > top(card("one")))
        fake.publish("chat", news(5, "It asks.", cart))
        fake.publish("chat", say(6, "The cart needs you."))
        fake.publish("chat", ask(7, "Later."))
        settle()
        find(card("one"))
        assertTrue(top(card("one")) > top("item-a6"))
        inCard(card("one"), "card-thread").assertDoesNotExist()
        rest()
        press(card("one"), "pick-0")
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    fun aNewCardTakesNeitherTheFocusNorThePress() = runTest {
        val fake = open(talk(5))
        openChat()
        tag("message").performClick().performTextInput("Half a th")
        settle()
        fake.asks("one", "cart", tea)
        rest()
        tag("message").assertIsFocused().assertTextContains("Half a th")
        fake.elsewhere("one", chosen("Tea"))
        rest()
        tag("message").assertIsFocused()
    }

    private fun handled(name: String) = compose.runOnIdle {
        app.watch.isOnScreen(NoticeDestination("m", name))
    }

    @Test
    fun aCardOnTheScreenNeedsNoNotification() = runTest {
        val fake = open(talk(60))
        openChat()
        awaits { shows("item-a60") }
        assertFalse(handled("one"))
        fake.asks("one", "cart", tea)
        settle()
        assertTrue(handled("one"))
        assertFalse(handled("two"))
        find("item-a25")
        settle()
        assertFalse(handled("one"))
        find(card("one"))
        settle()
        assertTrue(handled("one"))
        go("project-overview")
        assertFalse(handled("one"))
        go("back")
        find(card("one"))
        rest()
        assertTrue(handled("one"))
        assertFalse("a card does not count as read", "sessions.setRead" in fake.methods("one"))
        press(card("one"), "card-later")
        assertFalse(handled("one"))
        press(card("one"), "card-put-away")
        assertTrue(handled("one"))
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        settle()
        assertFalse(handled("one"))
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        assertTrue(handled("one"))
    }

    private fun FakeMachine.methods(session: String) =
        calls
            .filter { (it.params as? JsonObject)?.get("session") == JsonPrimitive(session) }
            .map { it.method }

    @Test
    @Config(qualifiers = "w400dp-h900dp")
    fun aLongChatDrawsNoMessageAgain() = runTest {
        val threads = (1..200).map { thread("t$it", "Thread $it", "working", "s$it") }
        val fake = open(talk(1000), threads)
        openChat()
        awaits { shows("item-a1000") }
        for (n in 1..10) fake.asks("s$n", "t$n", tea, at = now + 1_100_000 + n * 1000)
        settle()
        find(card("s10"))
        rest()
        trace()
        fake.change(thread("t10", "Thread 10", "waiting", "s10"))
        settle()
        val drawn = composed.toMap()
        for (part in listOf("ConversationItem", "AgentText", "UserText")) assertNull(
            "$part in $drawn",
            drawn[part],
        )
        assertTrue("$drawn", (drawn["MissionCard"] ?: 0) <= 1)
        composed.clear()
        fake.change(thread("t150", "Thread 150", "waiting", "s150"))
        settle()
        assertNull("$composed", composed["MissionCard"])
        assertNull("$composed", composed["ConversationItem"])
    }

    @Test
    fun nextRequestVisitsTheThreadsOfProjects() = runTest {
        val fake = open(talk(3))
        fake.change(member("own", null).sessionData { put("mission", JsonNull) })
        fake.asks("own", null, tea, at = now + 50)
        fake.change(
            waiting("own", null, "r-own-100", tea, 100, now + 50).sessionData {
                put("mission", JsonNull)
            }
        )
        fake.asks("one", "cart", tea, at = now + 20)
        settle()
        go("session-mine")
        next()
        assertEquals("one", sessions.selected.value)
        go("back")
        assertEquals("Back from a thread leads to its project", "chat", sessions.selected.value)
        next()
        next()
        assertEquals("own", sessions.selected.value)
    }

    private fun TestScope.next() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        go("next-request")
    }

    @Test
    fun nextRequestLeavesOutArchivedProjects() = runTest {
        val fake = open(talk(3)) { shop(archivedAt = 5) }
        fake.asks("one", "cart", tea)
        settle()
        go("session-mine")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        tag("next-request").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun everythingCanBePressedWithLargeTextOnASmallPhone() = runTest {
        val fake = open(talk(3))
        openChat()
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        for (name in listOf("pick-0", "pick-1", "write-answer", "card-open", "card-later")) {
            inCard(one, name).performScrollTo()
            rest()
            val bounds = inCard(one, name).getBoundsInRoot()
            assertTrue(name, bounds.bottom - bounds.top >= 48.dp)
            assertTrue(name, bounds.left >= 0.dp && bounds.right <= 320.dp)
            inCard(one, name).assertIsDisplayed()
        }
        press(one, "card-later")
        press(one, "card-put-away")
        inCard(one, "pick-1").performScrollTo()
        rest()
        press(one, "pick-1")
        assertEquals(1, fake.answers("one").size)
        press(one, "card-done")
        inCard(one, "card-open").performScrollTo().assertIsDisplayed()
        fake.asks("two", "pay", command)
        rest()
        inCard(card("two"), "choice-1").performScrollTo()
        rest()
        press(card("two"), "choice-1")
        assertEquals(1, fake.answers("two").size)
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land")
    fun aTurnedPhoneShowsTheFieldAboveTheKeyboard() = runTest {
        val fake = open(talk(20))
        openChat()
        awaits { shows("item-a20") }
        fake.asks("one", "cart", tea)
        rest()
        val one = card("one")
        inCard(one, "write-answer").performScrollTo()
        rest()
        press(one, "write-answer")
        val field = inCard(one, "written-0").assertIsFocused()
        val keyboard = TestKeyboard(field)
        keyboard.start(true)
        keyboard.move(200)
        keyboard.end()
        rest()
        val window = compose.onRoot().getBoundsInRoot().bottom - 200.dp
        for (name in listOf("written-0", "send-answer")) {
            val bounds = inCard(one, name).assertIsDisplayed().getBoundsInRoot()
            assertTrue("$name ends at ${bounds.bottom} of $window", bounds.bottom <= window + 1.dp)
        }
        keyboard.start(false)
        keyboard.move(0)
        keyboard.end()
        rest()
    }

    @Test
    fun aScreenReaderHearsOnceOfANewCard() = runTest {
        val fake = open(talk(3))
        fake.asks("one", "cart", tea)
        settle()
        openChat()
        fun live(name: String) =
            tag(name).fetchSemanticsNode().config.getOrNull(SemanticsProperties.LiveRegion)
        assertNull("a card from before", live(card("one")))
        fake.asks("two", "pay", tea, at = now + 70_000)
        settle()
        assertNotNull(live(card("two")))
        go("project-overview", "back")
        assertNull(live(card("two")))
    }

    @Test
    fun foldedDaysStandAboveAnOpenCard() = runTest {
        val day = 24 * 3600_000L
        val old = (1..6).map { say(it, "Old $it", at = now - 3 * day + it * 1000) }
        val fake = open(old + talk(4, from = 10))
        fake.asks("one", "cart", tea, at = now - 3 * day + 2500)
        settle()
        openChat()
        tag("timeline").performScrollToIndex(0)
        rest()
        assertTrue(shows(card("one")))
        press(card("one"), "pick-0")
        assertEquals(1, fake.answers("one").size)
    }
}
