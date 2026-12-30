package io.github.wilsonwan.whaleshark

import android.view.MotionEvent
import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlin.math.abs
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The card on which the coordinator suggests threads, and what a press on it does. */
class MissionSuggestionsTest : SuggestionFixture() {
    private val card = "item-l3"

    private fun answer(name: String, state: String) = buildJsonObject {
        put("id", id(name))
        put("state", state)
    }

    @Test
    fun aRowSaysHowItsThreadStands() = runTest {
        val fake = shop()
        openChat()
        tag(card).assertExists()
        assertEquals(
            "The cart, Keeps what the person wants to buy., suggested",
            said("cart"),
        )
        tag(start("cart")).assertIsEnabled()
        fake.change(listed(cart, "queued", starting = true))
        settle()
        assertEquals("The cart, Keeps what the person wants to buy., starting", said("cart"))
        gone(start("cart"))
        compose.onNodeWithTag("starting-${id("cart")}", useUnmergedTree = true).assertExists()
        fake.change(listed(cart, "queued"))
        settle()
        assertEquals("The cart, Starts when there is room", said("cart"))
        compose.onNodeWithTag("in-line-${id("cart")}", useUnmergedTree = true).assertExists()
        fake.change(listed(cart, "archived"))
        settle()
        assertEquals("The cart, Put away", said("cart"))
        tag("bring-back-${id("cart")}").assertIsEnabled()
        fake.change(listed(cart, "resolved"))
        settle()
        assertEquals("The cart, Resolved", said("cart"))
        row("cart").assertHasNoClickAction()
        fake.change(listed(cart, why = "The folder is gone."))
        settle()
        assertEquals("The cart, The folder is gone., could not start", said("cart"))
        tag(start("cart")).assertTextEquals("Try again")
        tag("start-suggestions").assertTextEquals("Start 3 threads")
        fake.change(listed(cart, "working", session = "one"))
        settle()
        assertEquals("The cart, Keeps what the person wants to buy., started", said("cart"))
        tag("start-suggestions").assertTextEquals("Start 2 threads")
        gone(start("cart"))
        compose.onNodeWithTag("started-${id("cart")}", useUnmergedTree = true).assertExists()
        press("suggestion-${id("cart")}")
        assertTrue(has("Session one"))
    }

    @Test
    fun aThreadThatStartedOnAnotherComputerSaysWhich() = runTest {
        val fake = shop()
        openChat()
        val about = "Keeps what the person wants to buy."
        for ((unreachable, place) in listOf(false to "On Desk", true to "On Desk, which is away")) {
            fake.change(
                thread(cart.first, cart.second, "working", on = "Desk", unreachable = unreachable)
            )
            settle()
            assertEquals("The cart, $place · $about, started", said("cart"))
        }
        row("cart").assertHasNoClickAction()
        gone(start("cart"))
        tag("start-suggestions").assertTextEquals("Start 2 threads")
    }

    @Test
    fun aThreadThatTheDirectoryLacksIsReadOnce() = runTest {
        val said = listOf(say(2, "Here is a plan.", at = 1), suggests(3, *all, at = 2))
        val fake = shop(said, listOf(listed(pay)), prepare = { suggestions(planned(cart)) })
        openChat()
        assertEquals("The cart, Keeps what the person wants to buy., suggested", said("cart"))
        assertEquals("The mail after an order, No longer suggested", said("mail"))
        gone(start("mail"))
        row("mail").assertHasNoClickAction()
        assertEquals(1, fake.reads())
        tag("start-suggestions").assertTextEquals("Start 2 threads")
    }

    @Test
    fun withoutAnswerARowHasNoButton() = runTest {
        shop(
            threads = emptyList(),
            prepare = {
                suggestions()
                hold("missions.get")
            },
        )
        openChat()
        assertEquals("The cart, Keeps what the person wants to buy.", said("cart"))
        gone(start("cart"))
        gone("start-suggestions")
    }

    @Test
    fun aPressStartsOneAndStaysThereUntilTheProjectSaysIt() = runTest {
        val fake = shop()
        openChat()
        val held = fake.hold("missions.startThreads")
        press(start("cart"))
        assertEquals(listOf(listOf("cart")), fake.starts())
        assertEquals("The cart, Keeps what the person wants to buy., starting", said("cart"))
        tag("start-suggestions").assertTextEquals("Start 2 threads")
        compose.onNodeWithTag("starting-${id("cart")}", useUnmergedTree = true).performTouchInput {
            click(center)
        }
        settle()
        gone("suggestion-sheet")
        assertEquals(1, fake.starts().size)
        held.complete(Unit)
        settle()
        assertEquals(
            "the answer comes before the directory",
            "The cart, Keeps what the person wants to buy., starting",
            said("cart"),
        )
        fake.change(listed(cart, "queued"))
        settle()
        assertEquals("The cart, Keeps what the person wants to buy., starting", said("cart"))
        fake.change(listed(cart, "queued", starting = true))
        pass(1000)
        assertNull(outcome())
        fake.change(listed(cart, "working", session = "one"))
        pass(500)
        assertEquals("The cart, Keeps what the person wants to buy., started", said("cart"))
        assertEquals("Started the thread The cart", outcome())
        pass(5000)
        assertNull(outcome())
        tag("project-overview").assertExists()
    }

    @Test
    fun aStartThatWaitsForRoomSaysSo() = runTest {
        val fake = shop()
        openChat()
        press(start("cart"))
        fake.change(listed(cart, "queued"))
        pass(1000)
        assertEquals("The cart, Starts when there is room", said("cart"))
        pass(500)
        assertEquals("The cart starts when there is room", outcome())
    }

    @Test
    @Config(qualifiers = "w320dp-h960dp")
    fun aWrappedWaitMessageKeepsTheNextStartInPlace() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        val fake =
            shop(
                listOf(say(2, "Here."), line(3, SUGGESTED_ACT, cart, pay)),
                listOf(listed(cart, about = "Items."), listed(pay, about = "Pay.")),
            )
        openChat()
        tag(start("pay")).assertIsDisplayed()
        val next = top(start("pay"))
        val height = row("cart").getUnclippedBoundsInRoot().height
        press(start("cart"))
        fake.change(listed(cart, "queued", about = "Items."))
        pass(1000)
        assertEquals("The cart, Starts when there is room", said("cart"))
        assertEquals(height, row("cart").getUnclippedBoundsInRoot().height)
        assertEquals(next, top(start("pay")), 1f)
        fake.change(listed(cart, "working", session = "one"))
        settle()
        assertEquals(next, top(start("pay")), 1f)
    }

    @Test
    fun aLateDirectoryNeverPutsTheStartButtonBack() = runTest {
        val fake = shop()
        openChat()
        press(start("cart"))
        pass(6_000)
        assertEquals("The cart, Starts when there is room", said("cart"))
        gone(start("cart"))
        tag("start-suggestions").assertTextEquals("Start 2 threads")
        press("start-suggestions")
        assertEquals(listOf(listOf("cart"), listOf("pay", "mail")), fake.starts())
        fake.change(listed(cart, why = "There is no room on the disk."))
        settle()
        tag(start("cart")).assertTextEquals("Try again").assertIsEnabled()
    }

    @Test
    fun aFastFailureIsNeverHiddenBehindALateAnswer() = runTest {
        val fake = shop()
        openChat()
        val held = fake.hold("missions.startThreads")
        press(start("cart"))
        fake.change(listed(cart, why = "The folder is gone."))
        settle()
        tag(start("cart")).assertTextEquals("Try again").assertIsNotEnabled()
        tag("start-suggestions").assertTextEquals("Start 2 threads")
        held.complete(Unit)
        settle()
        tag(start("cart")).assertIsEnabled()
        press(start("cart"))
        gone(start("cart"))
        assertEquals(2, fake.starts().size)
        pass(500)
        assertNull(outcome())
        fake.change(listed(cart, "working", session = "one"))
        pass(500)
        assertEquals("Started the thread The cart", outcome())
    }

    @Test
    fun aThreadThatFailsAtOnceCanBeTriedAgain() = runTest {
        val fake = shop()
        openChat()
        press(start("cart"))
        fake.change(listed(cart, why = "The folder is gone."))
        settle()
        tag(start("cart")).assertTextEquals("Try again").assertIsEnabled()
        pass(500)
        assertEquals("Could not start The cart. The folder is gone.", outcome())
        press(start("cart"))
        assertEquals(listOf(listOf("cart"), listOf("cart")), fake.starts())
    }

    @Test
    fun aSuccessfulRetryDoesNotKeepTheFailureAsTheDescription() = runTest {
        val fake =
            shop(
                listOf(say(2, "Here."), line(3, SUGGESTED_ACT, cart)),
                listOf(listed(cart, why = "Signed out.")),
            )
        openChat()
        assertEquals("The cart, Signed out., could not start", said("cart"))
        press(start("cart"))
        assertEquals("The cart, starting", said("cart"))
        fake.change(listed(cart, "working", session = "one"))
        settle()
        assertEquals("The cart, started", said("cart"))
        assertFalse(has("Signed out."))
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun retryingKeepsTheNextStartInPlace() = runTest {
        val reason = "The folder for the cart is missing. ".repeat(5)
        val fake = shop(threads = listOf(listed(cart, why = reason), listed(pay), listed(mail)))
        openChat()
        tag(start("cart")).assertTextEquals("Try again")
        val next = top(start("pay"))
        val last = top(start("mail"))
        val held = fake.hold("missions.startThreads")
        press(start("cart"))
        gone(start("cart"))
        assertEquals(next, top(start("pay")), 1f)
        press(start("pay"))
        held.complete(Unit)
        fake.change(listed(cart, "working", session = "one"))
        settle()
        assertEquals(listOf(listOf("cart"), listOf("pay")), fake.starts())
        assertEquals("The cart, Keeps what the person wants to buy., started", said("cart"))
        assertEquals(last, top(start("mail")), 1f)
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun retryingAShortErrorKeepsTheNextStartInPlaceWhenTheDescriptionReturns() = runTest {
        val fake =
            shop(threads = listOf(listed(cart, why = "Signed out."), listed(pay), listed(mail)))
        openChat()
        tag(start("cart")).assertTextEquals("Try again")
        val height = row("cart").getUnclippedBoundsInRoot().height
        val next = top(start("pay"))
        val held = fake.hold("missions.startThreads")
        press(start("cart"))
        assertEquals(next, top(start("pay")), 1f)
        val about = "Keep the items in the cart and show the total before the customer pays."
        fake.change(listed(cart, "queued", starting = true, about = about))
        settle()
        assertEquals("The cart, $about, starting", said("cart"))
        assertEquals(height, row("cart").getUnclippedBoundsInRoot().height)
        assertEquals(next, top(start("pay")), 1f)
        press(start("pay"))
        held.complete(Unit)
        settle()
        assertEquals(listOf(listOf("cart"), listOf("pay")), fake.starts())
    }

    @Test
    fun twoPressedQuicklyBothStart() = runTest {
        val fake = shop()
        openChat()
        fake.hold("missions.startThreads")
        tag(start("cart")).performClick()
        tag(start("mail")).performClick()
        settle()
        assertEquals(listOf(listOf("cart"), listOf("mail")), fake.starts())
        gone("start-suggestions")
        tag(start("pay")).assertExists()
    }

    @Test
    fun twoStartsAreHeardSeparatelyAndOnlyOnThePageThatStartedThem() = runTest {
        val fake = shop()
        openChat()
        press(start("cart"))
        press(start("pay"))
        fake.change(listed(cart, "working", session = "one"))
        fake.change(listed(pay, "queued"))
        pass(500)
        val acts = checkNotNull(shell.machines.value).single().sessions!!.suggestions
        assertTrue(acts.outcomes(chatPlace("another")).isEmpty())
        assertTrue(acts.outcomes(overviewPlace(id("shop"))).isEmpty())
        compose.onAllNodesWithTag("suggestion-outcome").assertCountEquals(2)
        compose.onNodeWithContentDescription("Started the thread The cart").assertExists()
        compose
            .onNodeWithContentDescription("The payment page starts when there is room")
            .assertExists()
        pass(5000)
        gone("suggestion-outcome")
    }

    @Test
    fun oneButtonStartsAllInTheirOrder() = runTest {
        val fake = shop()
        openChat()
        fake.change(listed(pay, "queued"))
        settle()
        tag("start-suggestions").assertTextEquals("Start 2 threads")
        press("start-suggestions")
        assertEquals(listOf(listOf("cart", "mail")), fake.starts())
        gone("start-suggestions")
        fake.change(listed(cart, "working", session = "one"))
        fake.change(listed(mail, "working", session = "two"))
        pass(500)
        assertEquals("Started 2 threads", outcome())
        tag("project-overview").assertExists()
    }

    @Test
    fun retryingOneThreadStillAnnouncesTheOthersThatStartedTogether() = runTest {
        val fake = shop()
        openChat()
        press("start-suggestions")
        fake.change(listed(mail, why = "Signed out."))
        fake.change(listed(cart, "working", session = "one"))
        fake.change(listed(pay, "queued", starting = true))
        pass(500)
        assertNull(outcome())
        press(start("mail"))
        fake.change(listed(pay, "working", session = "two"))
        pass(500)
        assertEquals("Started 2 threads", outcome())
        fake.change(listed(mail, "queued"))
        pass(500)
        compose.onAllNodesWithTag("suggestion-outcome").assertCountEquals(2)
        compose
            .onNodeWithContentDescription("The mail after an order starts when there is room")
            .assertExists()
    }

    @Test
    fun oneSuggestionHasNoButtonForAll() = runTest {
        shop(listOf(say(2, "Here."), suggests(3, cart)))
        openChat()
        tag(start("cart")).assertExists()
        gone("start-suggestions")
    }

    @Test
    fun aRefusedStartSaysWhyAndCanBeRepeated() = runTest {
        val fake = shop()
        openChat()
        fake.failNext("missions.startThreads", "conflict", "The disk is full.")
        press(start("cart"))
        tag("suggestion-problem").assertExists()
        assertTrue(has("The cart: The disk is full."))
        tag(start("cart")).assertIsEnabled()
        assertEquals(1, fake.starts().size)
        press("dismiss-suggestion-problem")
        gone("suggestion-problem")
        fake.failNext("missions.startThreads", "failed", "The disk is full.")
        press("start-suggestions")
        assertTrue(has("3 threads: The disk is full."))
        press(start("mail"))
        gone("suggestion-problem")
    }

    @Test
    fun aLostAnswerIsNotRepeatedByItself() = runTest {
        val fake = shop()
        openChat()
        fake.stall("missions.startThreads")
        press(start("cart"))
        fake.drop()
        settle()
        tag("suggestion-problem").assertExists()
        assertTrue(has(MISSION_LOST))
        tag(start("cart")).assertIsNotEnabled()
        fake.connect()
        settle()
        tag(start("cart")).assertIsEnabled()
        assertEquals(1, fake.starts().size)
    }

    @Test
    fun whatAnotherDeviceStartsIsNoError() = runTest {
        val fake = shop()
        openChat()
        fake.answers("missions.startThreads") {
            buildJsonObject { put("threads", JsonArray(listOf(answer("cart", "working")))) }
        }
        press(start("cart"))
        assertEquals(listOf(listOf("cart")), fake.starts())
        assertEquals("The cart, Keeps what the person wants to buy., started", said("cart"))
        row("cart").assertHasNoClickAction()
        fake.change(listed(cart, "working", session = "one"))
        settle()
        gone("suggestion-problem")
        row("cart").assertHasClickAction()
        assertEquals("The cart, Keeps what the person wants to buy., started", said("cart"))
    }

    @Test
    fun eachRowUsesItsOwnAnswerUntilTheDirectoryArrives() = runTest {
        val fake = shop()
        openChat()
        fake.answers("missions.startThreads") {
            buildJsonObject {
                putJsonArray("threads") {
                    add(answer("cart", "resolved"))
                    add(answer("pay", "queued"))
                    add(answer("mail", "idle"))
                }
            }
        }
        press("start-suggestions")
        pass(500)
        assertEquals("The cart, Resolved", said("cart"))
        assertEquals("The payment page, Starts when there is room", said("pay"))
        assertTrue(said("mail").endsWith(", started"))
        gone("start-suggestions")
        fake.change(listed(cart, "archived", session = "one"))
        fake.change(listed(pay, "queued", starting = true))
        settle()
        assertTrue(said("cart").endsWith(", started"))
        assertTrue(said("pay").endsWith(", starting"))
    }

    @Test
    fun aNewerCardTakesItsThreadsOver() = runTest {
        val fake = shop()
        openChat()
        fake.publish("chat", say(4, "I changed two."), suggests(5, pay, mail))
        settle()
        find("item-l3")
        assertEquals(
            1,
            compose.onAllNodesWithTag("suggestion-${id("pay")}").fetchSemanticsNodes().size,
        )
        assertTrue("before the directory says it", top("item-l5") < top("suggestion-${id("pay")}"))
        assertTrue(has(NEWER_HAS_OTHERS))
        tag(start("cart")).assertExists()
        fake.publish("chat", say(6, "And the last."), suggests(7, cart))
        settle()
        assertTrue(has(NEWER_HAS_ALL))
        assertFalse(has(NEWER_HAS_OTHERS))
    }

    @Test
    fun aCardWithoutAnythingToStartIsReplaced() = runTest {
        val fake = shop()
        openChat()
        fake.change(listed(cart, "working", session = "one"))
        fake.publish("chat", say(4, "I changed two."), suggests(5, pay, mail))
        settle()
        assertTrue(has(NEWER_HAS_ALL))
        assertEquals("The cart, Keeps what the person wants to buy., started", said("cart"))
    }

    @Test
    fun onlyTheNewestCardCanBringASuggestionBack() = runTest {
        val fake = shop()
        openChat()
        fake.publish("chat", say(4, "One more idea."), suggests(5, pay))
        fake.change(listed(pay, "archived"))
        settle()
        find("item-l3")
        assertTrue(has(NEWER_HAS_OTHERS))
        val putAway = "bring-back-${id("pay")}"
        val button = tag(putAway)
        button.assert(hasAnyAncestor(hasTestTag("item-l5")))
        button.performScrollTo()
        settle()
        press(putAway)
        assertEquals(JsonPrimitive(false), fake.sent("changeThread").single()["dismissed"])
        tag(start("pay")).assert(hasAnyAncestor(hasTestTag("item-l5")))
        fake.change(listed(pay, card = 5))
        settle()
        gone(putAway)
    }

    @Test
    fun loadingAnOlderPageKeepsAThreadOnlyOnTheLastCard() = runTest {
        val first = listOf(ask(1, "Plan."), suggests(2, cart, pay), say(3, "Two ideas."))
        val next = (4..60).map { ask(it, "Message $it") }
        val fake = shop(first + next + say(61, "Just one now.") + suggests(62, pay))
        openChat()
        val store = checkNotNull(shell.machines.value).single().sessions!!.timeline.value!!
        store.loadOlder()
        settle()
        tag("timeline").performScrollToKey("l2")
        settle()
        tag(start("cart")).assertIsDisplayed()
        gone(start("pay"))
        assertTrue(has(NEWER_HAS_OTHERS))
        press(start("cart"))
        assertEquals(listOf(listOf("cart")), fake.starts())
        tag("timeline").performScrollToKey("l62")
        settle()
        tag(start("pay")).assertIsDisplayed()
    }

    @Test
    fun aThreadIsPutAwayAndBroughtBack() = runTest {
        val fake = shop()
        openChat()
        val actions = row("cart").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        compose.runOnUiThread { actions.single { it.label == "Put away" }.action() }
        settle()
        val sent = fake.sent("changeThread").single()
        assertEquals(JsonPrimitive(id("cart")), sent["thread"])
        fake.change(listed(cart, "archived"))
        settle()
        assertEquals("The cart, Put away", said("cart"))
        tag("start-suggestions").assertTextEquals("Start 2 threads")
        assertEquals("Put away The cart", outcome())
        press("bring-back-${id("cart")}")
        assertEquals("Brought back The cart", outcome())
        assertEquals(2, fake.sent("changeThread").size)
        fake.change(listed(cart))
        settle()
        tag(start("cart")).assertIsEnabled()
    }

    @Test
    fun aPausedProjectStartsNothingUntilItGoesOn() = runTest {
        val fake = shop(prepare = { suggestions(pausedAt = 5) })
        openChat()
        for (button in listOf(start("cart"), "start-suggestions")) tag(button).assertIsNotEnabled()
        assertTrue(has("The project is paused."))
        fake.failNext("missions.pause", "failed", "The disk is full.")
        press("project-resume")
        assertTrue(has("The disk is full."))
        press("project-resume")
        assertEquals(JsonPrimitive(false), fake.sent("pause").last()["paused"])
        gone("project-paused")
        tag(start("cart")).assertIsEnabled()
    }

    @Test
    fun aServerThatDidNotOfferResumeNeverGetsTheCall() = runTest {
        val fake =
            shop(prepare = { suggestions(pausedAt = 5, offers = everything - MISSION_PAUSE) })
        openChat()
        assertTrue(has("The project is paused."))
        gone("project-resume")
        tag(start("cart")).assertIsNotEnabled()
        press("suggestion-${id("cart")}")
        gone("project-resume")
        tag("start-suggestion").assertIsNotEnabled()
        assertTrue(fake.sent("pause").isEmpty())
    }

    @Test
    fun anArchivedProjectOnlyOpensWhatStarted() = runTest {
        val fake =
            shop(
                threads =
                    listOf(
                        listed(cart, "idle", session = "one"),
                        listed(pay, "archived"),
                        listed(mail),
                    )
            )
        openChat()
        fake.change(
            fake.missions.add("shop", "New shop", session = "chat", archivedAt = 5, pausedAt = 5)
        )
        settle()
        tag("bring-back-${id("pay")}").assertIsNotEnabled()
        tag(start("mail")).assertIsNotEnabled()
        gone("project-paused")
        press("suggestion-${id("cart")}")
        assertTrue(has("Session one"))
    }

    @Test
    fun withoutAConnectionNothingIsSent() = runTest {
        val fake = shop(threads = listOf(listed(cart), listed(pay, "archived"), listed(mail)))
        openChat()
        fake.drop()
        settle()
        for (button in listOf(start("cart"), "start-suggestions", "bring-back-${id("pay")}")) tag(
                button
            )
            .assertIsNotEnabled()
        press("suggestion-${id("cart")}")
        tag("suggestion-sheet").assertExists()
        tag("start-suggestion").assertIsNotEnabled()
    }

    @Test
    fun anOlderServerShowsTheCardWithoutButtons() = runTest {
        val fake = shop(prepare = { suggestions(offers = emptyList()) })
        openChat()
        assertEquals("The cart, Keeps what the person wants to buy., suggested", said("cart"))
        gone(start("cart"))
        gone("start-suggestions")
        row("cart").assertHasNoClickAction()
        val acts = checkNotNull(shell.machines.value).single().sessions!!.suggestions
        val threads = listOf(id("cart"))
        acts.start(id("shop"), threads, chatPlace("chat"))
        assertEquals(MISSIONS_UPDATE, acts.failuresOf(threads).single().words)
        acts.change(id("shop"), id("cart"), "Write it.", "", { fail() }) { fail() }
        assertEquals(MISSIONS_UPDATE, acts.failuresOf(threads).single().words)
        acts.putAway(id("shop"), id("cart"), true, chatPlace("chat"))
        settle()
        assertTrue(fake.sent("changeTask").isEmpty())
        assertTrue(fake.sent("changeThread").isEmpty())
        assertEquals(emptyList<List<String>>(), fake.starts())
    }

    @Test
    fun aServerThatPutsNothingAwayStillStarts() = runTest {
        shop(
            threads = listOf(listed(cart), listed(pay, "archived"), listed(mail)),
            prepare = { suggestions(offers = everything - MISSION_THREAD_EDITS) },
        )
        openChat()
        tag(start("cart")).assertIsEnabled()
        gone("bring-back-${id("pay")}")
        val config = row("cart").fetchSemanticsNode().config
        assertFalse(SemanticsActions.CustomActions in config)
        press("suggestion-${id("cart")}")
        gone("put-away")
        tag("start-suggestion").assertIsEnabled()
    }

    @Test
    fun theCardStandsBelowTheSentenceThatAnnouncesIt() = runTest {
        val fake = shop(listOf(ask(1, "Plan it."), suggests(3, *all)))
        openChat()
        fake.publish("chat", step(4), say(5, "Here is a plan."))
        settle()
        assertTrue(top("item-a5") < top(card))
        fake.publish("chat", ask(6, "Thanks."))
        settle()
        assertTrue(top(card) < top("item-u6"))
    }

    @Test
    fun aPressedCardKeepsItsPlaceWhileItMovesToItsSentence() = runTest {
        val fake = shop(listOf(ask(1, "Plan it."), suggests(3, *all)))
        openChat()
        fake.hold("missions.startThreads")
        press(start("cart"))
        fake.publish("chat", say(5, "Here is a plan."))
        settle()
        assertEquals("The cart, Keeps what the person wants to buy., starting", said("cart"))
        gone(start("cart"))
    }

    @Test
    fun whatIsPressedStaysWhereItIs() = runTest {
        val before = (4..24).map { say(it, "Message $it") }
        val fake = shop(before + suggests(25, *all) + (26..27).map { ask(it, "Message $it") })
        openChat()
        find("suggestion-${id("cart")}")
        val place = top("suggestion-${id("cart")}")
        val under = top("item-u26")
        press(start("cart"))
        fake.change(listed(cart, "queued", starting = true, card = 25))
        settle()
        fake.change(listed(cart, "working", session = "one"))
        fake.publish("chat", line(28, "started", cart, session = "one"))
        settle()
        assertEquals(place, top("suggestion-${id("cart")}"), 1f)
        press("start-suggestions")
        fake.change(listed(pay, "working", session = "two"))
        settle()
        assertEquals(place, top("suggestion-${id("cart")}"), 1f)
        gone("start-suggestions")
        assertEquals("the card keeps its height", under, top("item-u26"), 1f)
    }

    @Test
    fun startingFromTheSheetKeepsTheLastCardInPlace() = runTest {
        val before = (1..24).map { say(it, "Message $it") }
        val threads = listOf(listed(cart, card = 25), listed(pay, card = 25))
        val fake = shop(before + suggests(25, cart, pay), threads)
        openChat()
        tag("start-suggestions").assertTextEquals("Start 2 threads").assertIsDisplayed()
        val place = top("suggestion-${id("cart")}")
        val next = top(start("pay"))
        press("suggestion-${id("cart")}")
        press("start-suggestion")
        gone("suggestion-sheet")
        gone("start-suggestions")
        assertEquals(listOf(listOf("cart")), fake.starts())
        assertEquals(place, top("suggestion-${id("cart")}"), 1f)
        assertEquals(next, top(start("pay")), 1f)
        fake.change(listed(cart, "working", session = "one"))
        settle()
        assertEquals(next, top(start("pay")), 1f)
    }

    @Test
    fun aPressThatWasMeantForWhatStoodThereBeforeDoesNothing() = runTest {
        val fake = shop()
        openChat()
        compose.mainClock.autoAdvance = false
        fake.publish("chat", say(4, "I changed one."), suggests(5, cart))
        repeat(6) {
            settle()
            compose.mainClock.advanceTimeByFrame()
        }
        tag(start("pay")).performClick()
        settle()
        assertEquals("the row has just moved there", 0, fake.starts().size)
        compose.mainClock.advanceTimeBy(1500)
        settle()
        tag(start("pay")).performClick()
        compose.mainClock.autoAdvance = true
        settle()
        assertEquals(listOf(listOf("pay")), fake.starts())
    }

    @OptIn(InternalComposeTracingApi::class)
    @Test
    fun aChangeOfOneThreadDrawsOnlyItsRowAnew() = runTest {
        val fake = shop()
        openChat()
        val drawn = mutableListOf<String>()
        Composer.setTracer(
            object : CompositionTracer {
                override fun isTraceInProgress() = true

                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    drawn += info.substringBefore(' ').substringAfterLast('.')
                }

                override fun traceEventEnd() = Unit
            }
        )
        try {
            fake.change(listed(cart, "queued"))
            settle()
        } finally {
            Composer.setTracer(null)
        }
        assertEquals("The cart, Starts when there is room", said("cart"))
        assertEquals(1, drawn.count { it == "SuggestionRow" })
        for (name in
            listOf("SuggestionCard", "ConversationItem", "AgentText", "UserText")) assertFalse(
            "$name in $drawn",
            name in drawn,
        )
    }

    @Test
    fun aRowIsHeardInOneGo() = runTest {
        shop()
        openChat()
        val config = row("cart").fetchSemanticsNode().config
        assertEquals("Read the task", config[SemanticsActions.OnClick].label)
        assertEquals(Role.Button, config[SemanticsProperties.Role])
        compose
            .onNode(hasText("Suggested threads"))
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        tag(start("cart")).assertHeightIsAtLeast(48.dp).assertTextEquals("Start")
        assertTrue(row("cart").fetchSemanticsNode().boundsInRoot.height >= 48)
    }

    @Test
    fun aCoveredStartDoesNotSendAnything() = runTest {
        val fake = shop()
        openChat()
        compose.touch(tag(start("cart")), MotionEvent.FLAG_WINDOW_IS_OBSCURED)
        settle()
        assertTrue(fake.starts().isEmpty())
        assertTrue(has("Another app covers this card."))
        compose.touch(tag(start("cart")), 0)
        settle()
        assertEquals(listOf(listOf("cart")), fake.starts())
    }

    @Test
    fun enterReadsTheTaskOnTheRowAndStartsOnlyOnTheButton() = runTest {
        fun enter(on: SemanticsNodeInteraction) {
            compose.runOnIdle { compose.activity.window.decorView.requestFocusFromTouch() }
            on.performSemanticsAction(SemanticsActions.RequestFocus)
                .assertIsFocused()
                .performKeyInput { pressKey(Key.Enter) }
            settle()
        }
        val fake = shop()
        openChat()
        enter(row("cart"))
        tag("suggestion-sheet").assertExists()
        assertTrue(fake.starts().isEmpty())
        press("close-suggestion")
        enter(tag(start("cart")))
        assertEquals(listOf(listOf("cart")), fake.starts())
        gone("suggestion-sheet")
        fake.change(listed(cart, "working", session = "one"))
        settle()
        compose.onNodeWithTag("started-${id("cart")}", useUnmergedTree = true).performTouchInput {
            click(center)
        }
        settle()
        assertTrue(has("Session one"))
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun largeTextOnANarrowScreenPutsTheButtonUnderTheWords() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        shop(listOf(say(2, "Here."), suggests(3, cart, pay)))
        openChat()
        find(card)
        row("cart").performScrollTo()
        settle()
        gone("jump-latest")
        gone("own-message")
        val row = row("cart").fetchSemanticsNode().boundsInRoot
        val button = tag(start("cart")).fetchSemanticsNode().boundsInRoot
        assertTrue("$button is in the lower half of $row", button.top > row.center.y)
        assertTrue(abs(button.right - row.right) < row.width / 4)
        tag("timeline").performScrollToNode(hasTestTag(card))
        tag("start-suggestions").performScrollTo().assertIsDisplayed()
    }
}
