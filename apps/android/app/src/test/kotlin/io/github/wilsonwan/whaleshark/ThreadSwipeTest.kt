package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_NAMES
import io.github.wilsonwan.whaleshark.protocol.SUGGEST_NAME
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ThreadSwipeTest : ProjectChatFixture() {
    private val both = listOf(MISSION_THREAD_EDITS, MISSION_THREAD_NAMES)

    private fun listed(cart: String = "idle", pay: String = "idle") =
        listOf(
            thread("cart", this.cart.second, cart, "one"),
            thread("pay", this.pay.second, pay, "two"),
            thread("mail", mail.second, "suggested"),
        )

    private suspend fun TestScope.start(
        threads: List<JsonObject> = listed(),
        timeline: List<JsonObject> = emptyList(),
        features: List<String> = both,
        archivedAt: Long? = null,
    ): FakeMachine {
        val fake =
            open(timeline, threads) {
                shop(archivedAt)
                this.features += features
            }
        fake.change(member("one", "cart"))
        testScheduler.runCurrent()
        return fake
    }

    private fun TestScope.overview() {
        openChat()
        go("project-overview")
    }

    private fun row(name: String): SemanticsNodeInteraction {
        val row = "thread-${id(name)}"
        tag("overview-list").performScrollToNode(hasTestTag(row))
        return tag(row)
    }

    private fun left(name: String) = row(name).fetchSemanticsNode().positionInRoot.x

    /** Moves by [share] of the width of the row, slowly enough not to be a fling. */
    private fun TestScope.swipe(name: String, share: Float) {
        row(name).performTouchInput {
            down(center)
            repeat(20) { moveBy(Offset(width * share / 20, 0f), 32) }
            advanceEventTime(200)
            up()
        }
        settle()
    }

    private fun buttons() =
        ThreadAct.entries
            .filter { shows("swipe-${it.name}") }
            .sortedBy { tag("swipe-${it.name}").fetchSemanticsNode().positionInRoot.x }

    private fun canBePressed(act: ThreadAct) {
        val button = tag("swipe-${act.name}").assertIsDisplayed().fetchSemanticsNode()
        val least = with(compose.density) { 48.dp.toPx() } - 1
        assertTrue(act.name, button.touchBoundsInRoot.height >= least)
        assertTrue(act.name, button.touchBoundsInRoot.width >= least)
        isWhole("swipe-${act.name}", act.label)
    }

    /** Checks that no word in the node [name] is cut. */
    private fun isWhole(name: String, words: String) {
        val found = mutableListOf<TextLayoutResult>()
        compose
            .onNode(hasText(words) and hasAnyAncestor(hasTestTag(name)), useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { check(it(found)) }
        val layout = found.single()
        val longest = layout.multiParagraph.intrinsics.minIntrinsicWidth
        assertTrue(words, layout.size.width >= longest - 1)
    }

    private fun actions(node: SemanticsNodeInteraction) =
        node.fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty()

    private fun words(node: SemanticsNodeInteraction) = actions(node).map { it.label }

    private fun hold(node: SemanticsNodeInteraction) =
        node.fetchSemanticsNode().config.getOrNull(SemanticsActions.OnLongClick)

    private fun changes(fake: FakeMachine) =
        fake.params("missions.changeThread").map { it.getValue("resolved").jsonPrimitive.boolean }

    @Test
    fun aSwipeShowsWhatCanBeDoneAndDoesNothingByItself() = runTest {
        val fake = start()
        overview()
        val rest = left("cart")
        swipe("cart", -0.9f)
        assertTrue(left("cart") < rest)
        assertEquals(listOf(ThreadAct.PIN, ThreadAct.RENAME, ThreadAct.RESOLVE), buttons())
        for (act in buttons()) canBePressed(act)
        assertEquals(emptyList<Boolean>(), changes(fake))
        tag("swipe-RESOLVE").performClick()
        settle()
        assertEquals(listOf(true), changes(fake))
        compose.onNodeWithText("Resolved \u201cThe cart\u201d.").assertExists()
        tag("threads-RESOLVED").assertExists()
        tag("undo").performClick()
        settle()
        assertEquals(listOf(true, false), changes(fake))
        tag("undo-line").assertDoesNotExist()
        assertEquals(rest, left("cart"))
        row("cart").assertIsDisplayed()
    }

    @Test
    fun aSwipeToTheRightDoesNothing() = runTest {
        val fake = start()
        overview()
        val rest = left("cart")
        swipe("cart", 0.9f)
        assertEquals(rest, left("cart"))
        assertTrue(fake.params("sessions.pin").isEmpty())
        assertTrue(buttons().isEmpty())
    }

    @Test
    fun aResolvedRowOffersRenameAndOpenAgain() = runTest {
        val fake = start(listed(cart = "resolved"))
        overview()
        go("threads-RESOLVED")
        swipe("cart", -0.5f)
        assertEquals(listOf(ThreadAct.RENAME, ThreadAct.REOPEN), buttons())
        tag("swipe-REOPEN").performClick()
        settle()
        assertEquals(listOf(false), changes(fake))
        tag("undo-line").assertDoesNotExist()
    }

    @Test
    fun aRowWithNothingToOfferDoesNotMove() = runTest {
        start(listed(cart = "archived"))
        overview()
        go("threads-ARCHIVED")
        for (name in listOf("mail", "cart")) {
            val rest = left(name)
            swipe(name, -0.6f)
            assertEquals(rest, left(name))
            assertEquals(emptyList<String>(), words(row(name)))
            assertNull(hold(row(name))?.label)
        }
        row("mail").performTouchInput { longClick() }
        settle()
        compose.onAllNodes(openSheet).assertCountEquals(0)
    }

    @Test
    fun anOlderServerOffersOnlyThePinAndTheMark() = runTest {
        start(features = emptyList())
        overview()
        assertEquals(listOf("Pin", "Mark as unread"), words(row("cart")))
        swipe("cart", -0.6f)
        assertEquals(listOf(ThreadAct.PIN), buttons())
    }

    @Test
    fun anArchivedProjectOffersNothing() = runTest {
        start(archivedAt = 5)
        go("place-MISSIONS")
        if (!shows("project-${id("shop")}")) go("projects-archived")
        go("project-${id("shop")}", "project-overview")
        val rest = left("cart")
        swipe("cart", -0.6f)
        assertEquals(rest, left("cart"))
        assertEquals(emptyList<String>(), words(row("cart")))
    }

    @Test
    fun onlyOneRowIsOpenAndAPressElsewhereOnlyClosesIt() = runTest {
        start()
        overview()
        val rest = left("cart")
        swipe("cart", -0.5f)
        swipe("pay", -0.5f)
        assertEquals(rest, left("cart"))
        assertTrue(left("pay") < rest)
        row("cart").performTouchInput { click(center) }
        settle()
        assertEquals(rest, left("pay"))
        tag("overview").assertExists()
        row("cart").performTouchInput { click(center) }
        settle()
        compose.onNodeWithText("Session one").assertExists()
    }

    @Test
    fun aThreadAtWorkSaysWhyItCannotBeResolved() = runTest {
        val fake = start()
        fake.change(member("one", "cart", "working"))
        overview()
        swipe("cart", -0.5f)
        tag("swipe-RESOLVE").assertHasClickAction().performClick()
        settle()
        compose
            .onNodeWithText(
                "Could not resolve \u201cThe cart\u201d. " +
                    "It is still at work. Stop it first, or wait."
            )
            .assertIsDisplayed()
        assertEquals(emptyList<Boolean>(), changes(fake))
        row("cart").performTouchInput { longClick() }
        settle()
        tag("thread-RESOLVE").assertIsNotEnabled()
        tag("thread-hold").assertTextEquals("It is still at work. Stop it first, or wait.")
        tag("thread-PIN").assertIsEnabled()
    }

    @Test
    fun aScreenReaderHasEveryActionOfTheMenu() = runTest {
        val fake = start()
        overview()
        val row = row("cart")
        assertEquals(listOf("Resolve", "Rename", "Pin", "Mark as unread"), words(row))
        assertEquals("Open the menu", hold(row)?.label)
        compose.runOnUiThread { actions(row).single { it.label == "Pin" }.action() }
        settle()
        assertEquals(1, fake.params("sessions.pin").size)
        tag("threads-PINNED").assertExists()
        assertEquals(
            listOf("Resolve", "Rename", "Unpin", "Mark as unread"),
            words(row("cart")),
        )
        compose.runOnUiThread { actions(row("cart")).single { it.label == "Rename" }.action() }
        settle()
        compose.onNodeWithText("Rename the thread").assertExists()
    }

    @Test
    fun holdingARowOrALineOpensTheSameMenu() = runTest {
        start(timeline = listOf(ask(1, "Do it"), say(2, "Starting."), line(3, "started", cart)))
        openChat()
        assertEquals("Open the menu", hold(threadLine("cart"))?.label)
        threadLine("cart").performTouchInput { longClick() }
        settle()
        for (act in listOf("RESOLVE", "RENAME", "PIN")) tag("thread-$act").assertExists()
        tag("thread-UNREAD").assertDoesNotExist()
        compose.onAllNodesWithTag("selection-bar").assertCountEquals(0)
        dismissSheet()
        settle()
        go("project-overview")
        row("cart").performTouchInput { longClick() }
        settle()
        for (act in listOf("RESOLVE", "RENAME", "PIN", "UNREAD")) tag("thread-$act").assertExists()
        tag("thread-RESOLVE").performClick()
        settle()
        compose.onAllNodes(openSheet).assertCountEquals(0)
        compose.onNodeWithText("Resolved \u201cThe cart\u201d.").assertExists()
        systemBack()
        settle()
        assertTrue(heard("cart"), "resolved" in heard("cart"))
        tag("undo-line").assertExists()
    }

    @Test
    fun theMenuSaysThatItIsNotConnectedOnlyWhenThatIsSo() = runTest {
        val fake = start()
        overview()
        row("cart").performTouchInput { longClick() }
        settle()
        val offline = compose.onNodeWithText("Not connected to", substring = true)
        offline.assertDoesNotExist()
        tag("thread-RESOLVE").assertIsEnabled()
        fake.disconnect(MachineState.Idle)
        settle()
        offline.assertExists()
        for (act in listOf("RESOLVE", "RENAME", "PIN")) tag("thread-$act").assertIsNotEnabled()
    }

    @Test
    fun theMenuFollowsItsThreadAndListsEarlierSessions() = runTest {
        val fake = start()
        fake.change(
            member("before", "cart").sessionData {
                put("title", "The first try")
                put("archivedAt", 7)
            }
        )
        overview()
        row("cart").performTouchInput { longClick() }
        settle()
        tag("thread-RESOLVE").assertExists()
        fake.change(thread("cart", "The basket", "resolved", "one"))
        settle()
        tag("thread-REOPEN").assertExists()
        tag("thread-RESOLVE").assertDoesNotExist()
        compose.onNode(hasText("The basket") and hasAnyAncestor(openSheet)).assertExists()
        go("thread-earlier")
        compose.onNodeWithText("The first try").assertExists()
        go("earlier-before")
        tag("overview").assertDoesNotExist()
    }

    @Test
    fun aNewNameShowsAndAForeignOneIsTold() = runTest {
        val fake = start()
        overview()
        swipe("cart", -0.5f)
        tag("swipe-RENAME").performClick()
        settle()
        tag("save-title").assertIsNotEnabled()
        tag("session-title").performTextReplacement("")
        tag("save-title").assertIsNotEnabled()
        tag("session-title").performTextReplacement("The basket")
        fake.change(thread("cart", "The trolley", "idle", "one"))
        settle()
        compose.onNodeWithText("It is now called \u201cThe trolley\u201d.").assertExists()
        tag("session-title").assertTextContains("The basket")
        tag("save-title").performClick()
        settle()
        compose.onAllNodes(openSheet).assertCountEquals(0)
        val label = row("cart").fetchSemanticsNode().config[SemanticsProperties.ContentDescription]
        assertTrue(label.toString(), label.single().startsWith("The basket"))
        tag("undo-line").assertDoesNotExist()
    }

    @Test
    fun aRowThatMovesDoesNotMoveWhatIsRead() = runTest {
        val names = (1..40).map { "t${it.toString().padStart(2, '0')}" }
        val fake =
            open(
                threads = names.map { thread(it, "Thread $it", "idle", "s-$it") },
                prepare = {
                    shop(parts = names.map { part(it, "Thread $it", "working", session = "s-$it") })
                    features += both
                },
            )
        for (name in names) fake.change(member("s-$name", name))
        overview()
        tag("overview-list").performScrollToIndex(20)
        settle()
        val seen = names.first { name ->
            compose.onAllNodesWithTag("thread-${id(name)}").fetchSemanticsNodes().any {
                it.boundsInRoot.top > tag("overview-list").fetchSemanticsNode().boundsInRoot.top
            }
        }
        val before = top("thread-${id(seen)}")
        fake.change(member("s-t39", "t39").sessionData { put("pinnedAt", 3) })
        settle()
        assertEquals(before, top("thread-${id(seen)}"), 1f)
        val machine = shell.machines.value!!.single().sessions!!
        compose.runOnIdle { machine.missions.threads.act(ThreadAct.RESOLVE, id("shop"), id("t38")) }
        settle()
        assertEquals(before, top("thread-${id(seen)}"), 1f)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun everythingCanBeReachedWithLargeTextOnASmallPhone() = runTest {
        val fake = start()
        fake.change(member("one", "cart", "working"))
        overview()
        swipe("cart", -0.9f)
        for (act in buttons()) canBePressed(act)
        assertEquals(3, buttons().size)
        row("cart").performTouchInput { longClick(Offset(10f, centerY)) }
        settle()
        if (!shows("thread-RESOLVE")) {
            row("cart").performTouchInput { longClick() }
            settle()
        }
        for (name in listOf("RESOLVE", "RENAME", "PIN", "UNREAD")) tag("thread-$name")
            .performScrollTo()
            .assertIsDisplayed()
        tag("thread-hold").performScrollTo().assertIsDisplayed()
    }

    /** Presses [entry] in the menu of the thread that the search on the home page found. */
    private fun TestScope.chooseFound(entry: String) {
        tag("session-one").performTouchInput { longClick() }
        settle()
        tag(entry).performScrollTo().performClick()
        settle()
        compose.onAllNodes(openSheet).assertCountEquals(0)
    }

    @Test
    fun whatFailsForAFoundThreadIsSaidAtTheSearch() = runTest {
        val fake =
            open(threads = listed()) {
                shop()
                features += both + SUGGEST_NAME
                agents = catalogue(capable().changed { put("canWriteTitles", true) })
                change(FakeMachine.settings("titleWriter" to JsonNull))
            }
        fake.change(member("one", "cart"))
        tap("search")
        tag("session-search").performTextInput("cart")
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(300)
        settle()
        for ((entry, method, words) in
            listOf(
                Triple("menu-Suggest a new name", "sessions.suggestName", "suggest a new name for"),
                Triple("thread-RESOLVE", "missions.changeThread", "resolve"),
                Triple("thread-PIN", "sessions.pin", "pin"),
            )) {
            fake.failNext(method, "storage_full", "The disk is full.")
            chooseFound(entry)
            compose
                .onNodeWithText("Could not $words \u201cThe cart\u201d. The disk is full.")
                .assertIsDisplayed()
            tag("dismiss-project-problem").performClick()
            settle()
            gone("project-problem")
        }
        fake.hold("missions.changeThread")
        chooseFound("thread-RESOLVE")
        gone("project-problem")
        fake.drop()
        settle()
        compose
            .onNodeWithText("Could not resolve \u201cThe cart\u201d. $MISSION_LOST")
            .assertIsDisplayed()
    }

    @Test
    fun aPinnedThreadStandsOnTopOfItsProjectAndNotAmongTheSessions() = runTest {
        val fake = start()
        fake.change(member("one", "cart", "working").sessionData { put("pinnedAt", 3) })
        settle()
        tag("session-mine").assertExists()
        tag("session-one").assertDoesNotExist()
        overview()
        val list = top("threads-PINNED")
        assertTrue(list < top("thread-${id("cart")}"))
        assertTrue(top("thread-${id("cart")}") < top("thread-${id("pay")}"))
    }

    @Test
    fun aPinnedThreadIsInNoWidget() = runTest {
        val fake = start()
        fake.change(member("one", "cart", "working").sessionData { put("pinnedAt", 3) })
        fake.change(FakeMachine.session("mine").sessionData { put("pinnedAt", 3) })
        testScheduler.runCurrent()
        val shown = fake.directory.snapshot.value.widgetSessions("m", now).map { it.target.id }
        assertEquals(listOf("mine"), shown)
    }
}
