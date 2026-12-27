package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import io.github.wilsonwan.whaleshark.watch.sessionData
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class NextRequestTest : ShellFixture() {
    @Test
    fun sendAndGoWaitsForAcceptanceAndPrefersARequestToAnUnreadAnswer() = runTest {
        val fake = openList(3)
        fake.change(FakeMachine.session("s1").sessionData { put("pinnedAt", 5) })
        fake.play("s2", Turn.QUESTION)
        fake.change(
            FakeMachine.session("s3").sessionData {
                put("state", "done")
                put("unread", true)
            }
        )
        flush()
        tap("session-s1")
        flush()
        val gate = fake.hold("sessions.send")
        sendAndGo()
        waitFor { fake.params("sessions.send").size == 1 }
        assertEquals("s1", selected)
        gate.complete(Unit)
        waitFor { selected == "s2" }
        assertEquals(1, fake.params("sessions.send").size)
    }

    @Test
    fun sendOpensTheFirstPinnedUnreadAnswerAndSkipsReadAndSnoozedSessions() = runTest {
        val fake = openList(5)
        val owner = shell.machines.value!!.single().sessions!!
        owner.drafts[DraftKey(owner.machineId, "s3")] = Draft("Keep this")
        for (i in 1..5) {
            fake.change(
                FakeMachine.session("s$i").sessionData {
                    put("state", "done")
                    put("unread", i != 4)
                    put("pinnedAt", i)
                    if (i == 3) putJsonObject("wentBack") { put("files", false) }
                    if (i == 5) put("snoozedUntil", System.currentTimeMillis() + 60000)
                }
            )
        }
        flush()
        tap("session-s1")
        flush()
        sendAndGo()
        waitFor { selected == "s3" }
        flush()
        tag("message").assertTextContains("Keep this")
        awaitTag("undo-went-back")
        tag("undo-went-back").assertIsEnabled()
    }

    @Test
    fun sendStaysHereWhenThereIsNothingToOpen() = runTest {
        val fake = openList(1)
        tap("session-s1")
        flush()
        sendAndGo()
        waitFor { fake.params("sessions.send").size == 1 }
        flush()
        assertEquals("s1", selected)
    }

    /** A message is kept on the disk before it goes, which takes real time. */
    private fun TestScope.waitFor(condition: () -> Boolean) =
        compose.waitUntil(10_000) {
            testScheduler.runCurrent()
            condition()
        }

    private fun sendAndGo() {
        tag("message").performTextReplacement("Continue")
        tag("send").performTouchInput { longClick() }
        compose.onNodeWithText("Send and go to next").performClick()
    }

    private val next
        get() = tag("next-request")

    private val menu
        get() =
            compose.onNode(
                hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation"))
            )

    /** Looks in the menu of the conversation, where nothing about requests is when none waits. */
    private fun assertOthersWait(count: Int) {
        menu.performClick()
        val sessions = if (count == 1) "session" else "sessions"
        if (count == 0) next.assertDoesNotExist()
        else next.assertTextEquals("Next request", "$count other $sessions waiting")
        dismissSheet()
    }

    private fun goToNext() {
        menu.performClick()
        next.performClick()
    }

    private val selected
        get() = shell.machines.value!!.single().sessions!!.selected.value

    @Test
    @Config(qualifiers = "w736dp-h900dp")
    fun wideComposerFollowsNewConnectionsAndOpensTheOldestWaitingSession() = runTest {
        val empty = compose.onNodeWithText("Your sessions appear here once a connection works.")
        val composer = tag("start-composer")
        empty.assertIsDisplayed()
        next.assertDoesNotExist()
        val fake = openList()
        flush()
        empty.assertDoesNotExist()
        composer.assertIsDisplayed()
        next.assertDoesNotExist()
        fake.play("s1", Turn.TOOL)
        fake.play("s1", Turn.TRUST)
        fake.play("s2", Turn.APPROVAL)
        flush()
        next
            .assertTextEquals("Next request")
            .assert(hasStateDescription("2 sessions waiting"))
            .assertIsDisplayed()
            .performClick()
        flush()
        tag("session-s2").assertIsSelected()
        assertEquals("s2", selected)
        assertOthersWait(1)
        systemBack()
        flush()
        composer.assertIsDisplayed()
        next.assertTextEquals("Next request")
        fake.drop()
        flush()
        next.assertDoesNotExist()
        assertTrue(fake.params("sessions.answer").isEmpty())
    }

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun theSplitHeaderKeepsTheToggleAndNextRequestReachable() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        fake.play("s2", Turn.TRUST)
        flush()
        val toggle = tag("toggle-session-list")
        val title =
            compose
                .onNode(
                    hasText("New session") and
                        SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)
                )
                .getUnclippedBoundsInRoot()
        assertTrue(title.left >= toggle.getUnclippedBoundsInRoot().right)
        assertTrue(title.right <= next.getUnclippedBoundsInRoot().left)
        next
            .assertContentDescriptionEquals("Next request")
            .assert(hasStateDescription("2 sessions waiting"))
            .performClick()
        flush()
        toggle.assertIsDisplayed()
        assertOthersWait(1)
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun theRequestLabelFollowsTheWidthOfTheResizedPane() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        flush()
        val grip = tag("session-list-grip")
        next.assertTextEquals("Next request")
        grip.performTouchInput { swipe(center, center + Offset(120.dp.toPx(), 0f), 200) }
        next.assertContentDescriptionEquals("Next request").assertIsDisplayed()
        grip.performTouchInput { swipe(center, center - Offset(120.dp.toPx(), 0f), 200) }
        next.assertTextEquals("Next request")
    }

    @Test
    fun nextVisitsEveryWaitingSessionInOrderAndWrapsWithoutAnswering() = runTest {
        val fake = openList(4)
        fake.play("s2", Turn.TOOL)
        fake.play("s2", Turn.TRUST)
        fake.play("s3", Turn.QUESTION)
        fake.play("s1", Turn.APPROVAL)
        flush()
        next.assertDoesNotExist()
        tap("session-s4")
        flush()
        assertOthersWait(3)
        for (id in listOf("s1", "s3", "s2", "s1")) {
            goToNext()
            flush()
            assertEquals(id, selected)
            assertOthersWait(2)
        }
        assertTrue(fake.params("sessions.answer").isEmpty())
    }

    @Test fun theOpeningHeaderReservesTheSameSpaceWithoutActions() = openingHeader()

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun theCompactOpeningHeaderLeavesFilesInTheMenu() = openingHeader()

    private fun openingHeader() = runTest {
        val fake = openList()
        val title = "Review folder permissions and run all of the tests on each platform"
        fake.change(FakeMachine.session("s2").sessionData { put("title", title) })
        fake.play("s1", Turn.QUESTION)
        fake.play("s2", Turn.TRUST)
        flush()
        val machine = shell.machines.value!!.single()
        val activity = compose.activity
        val preview = mutableStateOf(true)
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    val action =
                        nextRequest(listOf(machine.source()), machine, "s2", shell) { _, _ ->
                            error("Unexpected navigation")
                        }
                    if (preview.value) OpeningSession(machine, "s2", true, null)
                    else ConversationPane(machine, "s2", {}, action) {}
                }
            }
        }
        flush()
        val heading = compose.onNodeWithText(title, useUnmergedTree = true)
        val before = heading.assertIsDisplayed().getUnclippedBoundsInRoot()
        compose.onNodeWithText("Trust needed", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodes(hasClickAction(), useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText("Trust needed").assertDoesNotExist()
        assertNull(machine.sessions?.selected?.value)
        assertTrue(fake.timelineCalls().isEmpty())

        machine.sessions!!.selected.value = "s2"
        preview.value = false
        flush()
        assertEquals(before, heading.getUnclippedBoundsInRoot())
        assertOthersWait(1)
        tag("back").assertIsDisplayed()
        tag("session-files").assertDoesNotExist()
        menu.performClick()
        tag("session-files").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w411dp-h900dp")
    fun jumpLeavesTheHeaderInPlaceAndExpiresWhenSwitching() = jumpHeader()

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun theCompactHeaderKeepsTheTitleAndActionsReachableWhileReading() = jumpHeader()

    private fun jumpHeader() = runTest {
        val fake = openList()
        val title = "Review folder permissions and run all of the tests on each platform"
        fake.change(FakeMachine.session("s1").sessionData { put("title", title) })
        fake.publish(
            "s1",
            *Array(36) { index ->
                val seq = index + 1
                buildJsonObject {
                    put("id", "line-$seq")
                    put("seq", seq)
                    put("rev", seq)
                    put("kind", "user")
                    put("time", seq)
                    put("text", "line $seq")
                }
            },
        )
        fake.play("s2", Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        awaitTag("item-line-36")
        val menuBounds = menu.getUnclippedBoundsInRoot()
        val headingBounds = compose.onNodeWithText(title).getUnclippedBoundsInRoot()
        val list = tag("timeline")
        val history = list.getUnclippedBoundsInRoot()
        val composer = tag("message").getUnclippedBoundsInRoot()
        val control = tag("jump-latest")
        control.assertDoesNotExist()
        compose.mainClock.autoAdvance = false
        val first =
            try {
                list.performScrollToKey("line-10")
                compose.mainClock.advanceTimeUntil(1500) {
                    compose.onAllNodesWithTag("jump-latest").fetchSemanticsNodes().isNotEmpty()
                }
                control.getBoundsInRoot()
            } finally {
                compose.mainClock.autoAdvance = true
            }
        flush()
        val jump = control.assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(first, jump)
        assertEquals(48.dp, jump.bottom - jump.top)
        val heading = compose.onNodeWithText(title).getUnclippedBoundsInRoot()
        assertTrue(heading.right - heading.left >= 92.dp)
        assertEquals(headingBounds, heading)
        assertTrue(jump.top >= history.top && jump.right <= history.right)
        assertTrue(jump.bottom <= composer.top)
        assertEquals(history, list.getUnclippedBoundsInRoot())
        assertEquals(composer, tag("message").getUnclippedBoundsInRoot())
        tag("back").assertIsDisplayed()
        menu.assertIsDisplayed()
        assertEquals(menuBounds, menu.getUnclippedBoundsInRoot())
        menu.performClick()
        tag("session-files").assertIsDisplayed()
        tap("menu-Details")
        dismissSheet("Details")
        menu.performClick()
        val stale =
            checkNotNull(control.fetchSemanticsNode().config[SemanticsActions.OnClick].action)
        val switch = checkNotNull(next.fetchSemanticsNode().config[SemanticsActions.OnClick].action)
        compose.runOnUiThread {
            assertTrue(switch())
            assertTrue(stale())
        }
        flush()
        assertEquals("s2", selected)
        assertEquals(1, fake.timelineCalls().count { it == "timeline.subscribe s2" })
        tag("choice-0").assertIsDisplayed()
        control.assertDoesNotExist()
    }

    @Test
    fun nextShowsOnlyTheIncomingRequestKindUntilItsControlsAreReady() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        fake.play("s2", Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        tag("written-0").assertExists()
        val history = fake.hold("timeline.subscribe")
        val details = fake.hold("timeline.fetch")
        goToNext()

        val pending = tag("request-loading")
        fun checkPending() {
            pending
                .assertIsDisplayed()
                .assertTextContains("Approval needed")
                .assertHasNoClickAction()
                .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
            tag("timeline-loading").assertDoesNotExist()
            tag("request").assertDoesNotExist()
            tag("choice-0").assertDoesNotExist()
            tag("written-0").assertDoesNotExist()
        }
        checkPending()
        val top = pending.getUnclippedBoundsInRoot().top
        flush()
        checkPending()
        assertEquals(top, pending.getUnclippedBoundsInRoot().top)
        details.complete(Unit)
        flush()
        pending.assertDoesNotExist()
        tag("timeline-loading").assertDoesNotExist()
        tag("choice-0").assertIsDisplayed()
        compose
            .onNode(hasText("Run tests") and hasAnyAncestor(hasTestTag("request")))
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        history.complete(Unit)
        flush()
        tag("choice-0").assertIsDisplayed()
        assertEquals(1, fake.timelineCalls().count { it == "timeline.fetch s2" })
        assertTrue(fake.params("sessions.answer").isEmpty())
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun afterAnsweringNextStartsAtTheOldestRequestAndPreservesDrafts() = runTest {
        val fake = openList(3)
        tap("session-s1")
        testScheduler.runCurrent()
        flush()
        tag("message").performTextReplacement("Unsent")
        fake.play("s1", Turn.QUESTION)
        flush()
        assertOthersWait(0)
        tag("written-0").performTextReplacement("Half written")
        fake.play("s2", Turn.TOOL)
        fake.play("s2", Turn.TRUST)
        fake.play("s3", Turn.APPROVAL)
        flush()
        assertOthersWait(2)
        tag("session-files").assertDoesNotExist()
        menu.assertIsDisplayed().assertWidthIsAtLeast(48.dp).performClick()
        next.assertHasClickAction().assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        compose.onAllNodes(hasContentDescription("Files") or hasText("Files")).assertCountEquals(1)
        tag("session-files").assertTextEquals("Files").performClick()
        flush()
        tag("files").assertIsDisplayed()
        tap("back")
        flush()
        goToNext()
        flush()
        assertEquals("s3", selected)
        tag("choice-0").assertIsDisplayed()
        assertTrue(fake.params("sessions.answer").isEmpty())
        tap("choice-0")
        flush()
        assertEquals("s3", selected)
        tag("request").assertDoesNotExist()
        goToNext()
        flush()
        assertEquals("s1", selected)
        tag("written-0").assertTextContains("Half written")
        compose.collapseRequest()
        tag("message").assertTextContains("Unsent")
        assertOthersWait(1)
        assertEquals(1, fake.params("sessions.answer").size)
        tap("back")
        tag("home").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun sameIdOnAnotherConnectionOpensBesideTheUnchangedFilteredList() = acrossComputers(false)

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun sendAndGoReachesTheSameIdOnAnotherComputer() = acrossComputers(true)

    private fun acrossComputers(send: Boolean) = runTest {
        val office = FakeMachine(backgroundScope)
        val studio = FakeMachine(backgroundScope)
        office.connect()
        studio.connect()
        studio.play("s", Turn.APPROVAL)
        app.sessions = { connection, project ->
            MachineSessions(
                if (connection.entry.id == "m") office else studio,
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
            )
        }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(listOf(entry, entry.copy(id = "n", name = "studio")))
        shell.load()
        filterBy("filter-m", "project-p")
        tap("session-s")
        flush()
        tag("session-s").assertIsSelected()
        assertOthersWait(1)
        if (send) sendAndGo() else goToNext()
        if (send) waitFor { office.params("sessions.send").size == 1 }
        flush()
        assertEquals(if (send) 1 else 0, office.params("sessions.send").size)
        tag("choice-0").assertIsDisplayed()
        compose.onNodeWithText("studio · Demo").assertIsDisplayed()
        assertOthersWait(0)
        tag("chip-connection").assertContentDescriptionEquals("Remove filter: office")
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Demo")
        tag("session-s").assertIsNotSelected()
        compose.openDetails()
        tag("details").assertExists()
        dismissSheet("Details")
        systemBack()
        tag("conversation").assertDoesNotExist()
        tag("session-s").assertIsDisplayed()
        assertTrue(studio.params("sessions.answer").isEmpty())
    }

    @Test
    fun filesIsInTheMenuAndAClosedRequestDoesNotReturnWhileTheDirectoryCatchesUp() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        fake.play("s2", Turn.APPROVAL)
        tap("session-s1")
        flush()
        tag("session-files").assertDoesNotExist()
        menu.performClick()
        tag("session-files").assertTextEquals("Files").assertHeightIsAtLeast(48.dp)
        tap("menu-Details")
        dismissSheet("Details")
        val answer = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "request_closed", "Already answered")
        tap("dismiss-request")
        flush()
        menu.performClick()
        next.assertIsNotEnabled()
        answer.complete(Unit)
        flush()
        next.assertIsEnabled().performClick()
        flush()
        assertEquals("s2", selected)
        assertOthersWait(0)
        assertEquals(1, fake.params("sessions.answer").size)
    }

    @Test
    fun requestsAnsweredOutsideTheConversationLeaveTheCountImmediately() = runTest {
        val fake = openList(3)
        tap("session-s1")
        flush()
        fake.play("s2", Turn.APPROVAL)
        fake.play("s3", Turn.QUESTION)
        flush()
        assertOthersWait(2)
        val machine = checkNotNull(shell.machines.value!!.single().sessions)
        val directory = fake.directory.snapshot.value
        val summary = checkNotNull(directory.sessionData("s2")?.request)
        val composer = machine.composerFor("s2", checkNotNull(directory.cursor).epoch)
        val request = PendingRequest(composer, summary).also { composer.request = it }
        val connection = checkNotNull(machine.connection)
        assertTrue(request.reserve(connection))
        flush()
        assertOthersWait(1)
        request.finish(connection, SessionResult.Success(Unit))
        flush()
        assertOthersWait(1)
        goToNext()
        flush()
        assertEquals("s3", selected)
        assertOthersWait(0)
    }

    private val pill
        get() = tag("next-pill")

    @Test
    fun anAnswerOffersTheNextSessionAndOpensNothingByItself() = runTest {
        val fake = openList(3)
        for (id in listOf("s1", "s2", "s3")) fake.play(id, Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        pill.assertDoesNotExist()
        tap("choice-0")
        flush()
        assertEquals("s1", selected)
        pill.assertTextEquals("2 more need you · Next").assertHeightIsAtLeast(32.dp)
        pill.performClick()
        flush()
        assertEquals("s2", selected)
        pill.assertDoesNotExist()
        tap("choice-0")
        flush()
        pill.assertTextEquals("1 more needs you · Next")
        tap("back")
        flush()
        tap("session-s2")
        flush()
        pill.assertDoesNotExist()
        assertEquals(2, fake.params("sessions.answer").size)
    }

    @Test
    fun theOfferGoesWhenThePersonWritesAndStaysAway() = runTest {
        val fake = openList(2)
        fake.play("s1", Turn.APPROVAL)
        fake.play("s2", Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        tap("choice-0")
        flush()
        pill.assertExists()
        tag("message").performTextReplacement("Also")
        flush()
        pill.assertDoesNotExist()
        tag("message").performTextReplacement("")
        flush()
        pill.assertDoesNotExist()
        assertOthersWait(1)
    }

    @Test
    fun theOfferGoesWhenNothingWaitsAndALaterRequestDoesNotBringItBack() = runTest {
        val fake = openList(2)
        fake.play("s1", Turn.APPROVAL)
        fake.play("s2", Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        tap("choice-0")
        flush()
        pill.assertExists()
        fake.change(FakeMachine.session("s2"))
        flush()
        pill.assertDoesNotExist()
        fake.play("s2", Turn.QUESTION)
        flush()
        assertOthersWait(1)
        pill.assertDoesNotExist()
    }

    @Test
    fun anAnswerThatIsTakenAfterThePersonLeftOffersNothingLater() = runTest {
        val fake = openList(2)
        fake.play("s1", Turn.APPROVAL)
        fake.play("s2", Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        val answer = fake.hold("sessions.answer")
        tap("choice-0")
        flush()
        systemBack()
        flush()
        answer.complete(Unit)
        flush()
        tap("session-s1")
        flush()
        tag("request").assertDoesNotExist()
        pill.assertDoesNotExist()
        assertOthersWait(1)
    }

    @Test
    fun anAnswerThatFailedOffersNothing() = runTest {
        val fake = openList(2)
        fake.play("s1", Turn.APPROVAL)
        fake.play("s2", Turn.APPROVAL)
        flush()
        tap("session-s1")
        flush()
        fake.failNext("sessions.answer", "queue_full", "The queue is full.")
        tap("choice-0")
        flush()
        tag("request").assertExists()
        pill.assertDoesNotExist()
    }

    @Test
    fun aStaleTapCannotFollowAReplacementRequestOrAnOfflineSession() = runTest {
        val fake = openList()
        tap("session-s1")
        testScheduler.runCurrent()
        flush()
        fake.play("s2", Turn.QUESTION)
        flush()
        menu.performClick()
        val oldTap = checkNotNull(next.fetchSemanticsNode().config[SemanticsActions.OnClick].action)
        fake.change(
            FakeMachine.session("s2").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("kind", "trust")
                    put("id", "r-2")
                    put("seq", 2)
                    put("at", 2)
                }
            }
        )
        compose.runOnUiThread { oldTap() }
        flush()
        assertEquals("s1", selected)
        if (compose.onAllNodes(isPopup()).fetchSemanticsNodes().isEmpty()) menu.performClick()
        val tap = checkNotNull(next.fetchSemanticsNode().config[SemanticsActions.OnClick].action)
        fake.drop()
        compose.runOnUiThread { tap() }
        flush()
        assertOthersWait(0)
        assertEquals("s1", selected)
        fake.connect()
        flush()
        assertOthersWait(1)
        fake.change(FakeMachine.session("s2").sessionData { put("state", "needs-you") })
        flush()
        assertOthersWait(0)
    }
}
