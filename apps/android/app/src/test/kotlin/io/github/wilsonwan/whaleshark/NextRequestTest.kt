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
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class NextRequestTest : ShellFixture() {
    private val next
        get() = tag("next-request")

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
        next.assert(hasStateDescription("1 other session waiting"))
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
        next.assertIsDisplayed()
        tag("session-files").assertDoesNotExist()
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
        next.assert(hasStateDescription("3 other sessions waiting"))
        for (id in listOf("s1", "s3", "s2", "s1")) {
            next.performClick()
            flush()
            assertEquals(id, selected)
            next.assert(hasStateDescription("2 other sessions waiting"))
        }
        assertTrue(fake.params("sessions.answer").isEmpty())
    }

    @Test fun theOpeningHeaderReservesTheSameSpaceWithoutActions() = openingHeader(compact = false)

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun theCompactOpeningHeaderLeavesFilesInTheMenu() = openingHeader(compact = true)

    private fun openingHeader(compact: Boolean) = runTest {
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
                        nextRequestAction(listOf(machine.source()), machine, "s2", shell) { _, _ ->
                            error("Unexpected navigation")
                        }
                    if (preview.value) OpeningSession(machine, "s2", true, action)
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
        next.assertIsDisplayed().assert(hasStateDescription("1 other session waiting"))
        tag("back").assertIsDisplayed()
        if (compact) tag("session-files").assertDoesNotExist()
        else tag("session-files").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w411dp-h900dp")
    fun jumpLeavesTheOtherHeaderActionsInPlaceAndExpiresWhenSwitching() = jumpHeader(false)

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun theCompactHeaderKeepsTheTitleAndActionsReachableWhileReading() = jumpHeader(true)

    private fun jumpHeader(compact: Boolean) = runTest {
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
        val menu = compose.onNodeWithContentDescription("Menu")
        val nextBounds = next.getUnclippedBoundsInRoot()
        val menuBounds = menu.getUnclippedBoundsInRoot()
        val files = tag("session-files")
        val filesBounds = if (compact) null else files.getUnclippedBoundsInRoot()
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
        assertTrue(heading.right <= jump.left)
        assertTrue(jump.right <= next.getUnclippedBoundsInRoot().left)
        assertTrue(jump.bottom <= history.top)
        assertEquals(history, list.getUnclippedBoundsInRoot())
        assertEquals(composer, tag("message").getUnclippedBoundsInRoot())
        tag("back").assertIsDisplayed()
        menu.assertIsDisplayed()
        if (compact) {
            files.assertDoesNotExist()
            menu.performClick()
            tag("menu-Files").assertIsDisplayed()
            tap("menu-Details")
            dismissSheet("Details")
        } else {
            assertEquals(nextBounds, next.getUnclippedBoundsInRoot())
            assertEquals(menuBounds, menu.getUnclippedBoundsInRoot())
            assertEquals(filesBounds, files.getUnclippedBoundsInRoot())
        }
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
        next.performClick()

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
            .onNode(hasText("Approval needed") and hasAnyAncestor(hasTestTag("request")))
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
        next.assertDoesNotExist()
        tag("written-0").performTextReplacement("Half written")
        fake.play("s2", Turn.TOOL)
        fake.play("s2", Turn.TRUST)
        fake.play("s3", Turn.APPROVAL)
        flush()
        next
            .assertContentDescriptionEquals("Next request")
            .assertHasClickAction()
            .assert(hasStateDescription("2 other sessions waiting"))
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
        tag("session-files").assertDoesNotExist()
        compose
            .onNodeWithContentDescription("Menu")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(48.dp)
            .performClick()
        compose.onAllNodes(hasContentDescription("Files") or hasText("Files")).assertCountEquals(1)
        tag("menu-Files").assertTextEquals("Files").performClick()
        flush()
        tag("files").assertIsDisplayed()
        tap("back")
        flush()
        next.performClick()
        flush()
        assertEquals("s3", selected)
        tag("choice-0").assertIsDisplayed()
        assertTrue(fake.params("sessions.answer").isEmpty())
        tap("choice-0")
        flush()
        assertEquals("s3", selected)
        tag("request").assertDoesNotExist()
        next.performClick()
        flush()
        assertEquals("s1", selected)
        tag("message").assertTextContains("Unsent")
        tag("written-0").assertTextContains("Half written")
        next.assert(hasStateDescription("1 other session waiting"))
        assertEquals(1, fake.params("sessions.answer").size)
        tap("back")
        tag("home").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun sameIdOnAnotherConnectionOpensBesideTheUnchangedFilteredList() = runTest {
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
        tap("filter")
        tap("filter-m")
        tap("filter")
        tap("project-p")
        tap("session-s")
        flush()
        tag("session-s").assertIsSelected()
        next.assert(hasStateDescription("1 other session waiting")).performClick()
        flush()
        tag("choice-0").assertIsDisplayed()
        compose.onNodeWithText("studio · Demo").assertIsDisplayed()
        next.assertDoesNotExist()
        tag("chip-connection").assertContentDescriptionEquals("Remove filter: office")
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Demo")
        tag("session-s").assertIsNotSelected()
        tag("session-files").assertIsDisplayed()
        compose.openDetails()
        tag("details").assertExists()
        dismissSheet("Details")
        systemBack()
        tag("conversation").assertDoesNotExist()
        tag("session-s").assertIsDisplayed()
        assertTrue(studio.params("sessions.answer").isEmpty())
    }

    @Test
    fun filesStaysOnTheBarAndAClosedRequestDoesNotReturnWhileTheDirectoryCatchesUp() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        fake.play("s2", Turn.APPROVAL)
        tap("session-s1")
        flush()
        tag("session-files").assertContentDescriptionEquals("Files").assertWidthIsAtLeast(48.dp)
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-Files").assertDoesNotExist()
        tap("menu-Details")
        dismissSheet("Details")
        val answer = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "request_closed", "Already answered")
        tap("dismiss-request")
        flush()
        next.assertIsNotEnabled()
        answer.complete(Unit)
        flush()
        next.assertIsEnabled().performClick()
        flush()
        assertEquals("s2", selected)
        next.assertDoesNotExist()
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
        next.assert(hasStateDescription("2 other sessions waiting"))
        val machine = checkNotNull(shell.machines.value!!.single().sessions)
        val directory = fake.directory.snapshot.value
        val summary = checkNotNull(directory.sessionData("s2")?.request)
        val composer = machine.composerFor("s2", checkNotNull(directory.cursor).epoch)
        val request = PendingRequest(composer, summary).also { composer.request = it }
        val connection = checkNotNull(machine.connection)
        assertTrue(request.reserve(connection))
        flush()
        next.assert(hasStateDescription("1 other session waiting"))
        request.finish(connection, SessionResult.Success(Unit))
        flush()
        next.assert(hasStateDescription("1 other session waiting")).performClick()
        flush()
        assertEquals("s3", selected)
        next.assertDoesNotExist()
    }

    @Test
    fun aStaleTapCannotFollowAReplacementRequestOrAnOfflineSession() = runTest {
        val fake = openList()
        tap("session-s1")
        testScheduler.runCurrent()
        flush()
        fake.play("s2", Turn.QUESTION)
        flush()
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
        val tap = checkNotNull(next.fetchSemanticsNode().config[SemanticsActions.OnClick].action)
        fake.drop()
        compose.runOnUiThread { tap() }
        flush()
        next.assertDoesNotExist()
        assertEquals("s1", selected)
        fake.connect()
        flush()
        next.assertIsDisplayed()
        fake.change(FakeMachine.session("s2").sessionData { put("state", "needs-you") })
        flush()
        next.assertDoesNotExist()
    }
}
