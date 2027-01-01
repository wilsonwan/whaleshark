package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.CHECKED_SESSION_LIST_WRITES
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MANUAL_WAKE
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SessionLine
import io.github.wilsonwan.whaleshark.protocol.SessionLineKind
import io.github.wilsonwan.whaleshark.protocol.SessionPull
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.archiveSession
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class HomePaneTest : ShellFixture() {
    private suspend fun TestScope.disconnected(): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(listComputer(), FakeMachine.project(), FakeMachine.session("s")),
            )
        fake.features = listOf(CHECKED_SESSION_LIST_WRITES, MANUAL_WAKE)
        openList(fake)
        flush()
        fake.disconnect(MachineState.Reconnecting(0, "away"))
        waitForList("0 changes waiting")
        return fake
    }

    private fun TestScope.waitForList(text: String) {
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun offlineMenusSwipesAndUndoShareTheWaitingList() = runTest {
        val fake = disconnected()
        val row = tag("session-s")
        val labels =
            row.fetchSemanticsNode().config[SemanticsActions.CustomActions].map { it.label }
        assertTrue(labels.containsAll(listOf("Pin", "Archive", "Snooze")))
        more("s")
        tag("menu-Archive").assertIsEnabled()
        tag("menu-Rename").assertIsNotEnabled()
        tap("menu-Snooze")
        tag("snooze-manual").performScrollTo().performClick()
        waitForList("1 change waiting")
        tag("snoozed").assertExists()
        tap("undo")
        waitForList("0 changes waiting")
        row.performTouchInput { swipeRight() }
        waitForList("1 change waiting")
        row.assertContentDescriptionContains("Change waiting", substring = true)
        more("s")
        tag("menu-Unpin").assertIsEnabled()
        tap("menu-Archive")
        waitForList("Session archived")
        row.assertDoesNotExist()
        compose.onNodeWithText("Reconnecting · 1 change waiting", substring = true).assertExists()
        tap("undo")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("session-s").fetchSemanticsNodes().isNotEmpty()
        }
        row.assertContentDescriptionContains("pinned", substring = true)
        assertTrue(fake.params("sessions.pin").isEmpty())
        assertTrue(fake.params("sessions.archive").isEmpty())
    }

    @Test
    fun theOpenSessionOffersTheSameOfflineActions() = runTest {
        val fake = disconnected()
        tap("session-s")
        awaitTag("conversation")
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-Archive").assertIsEnabled()
        tag("menu-Snooze").assertIsEnabled()
        tag("menu-Rename").assertIsNotEnabled()
        tap("menu-Pin")
        waitForList("Session pinned")
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-Unpin").assertIsEnabled()
        assertTrue(fake.params("sessions.pin").isEmpty())
    }

    @Test
    fun aFailedSaveLeavesTheSessionInPlace() = runTest {
        disconnected()
        val location = app.noBackupFilesDir.resolve("session-list-changes")
        assertTrue(location.createNewFile())
        more("s")
        tap("menu-Archive")
        waitForList("Could not save the list changes")
        tag("session-s").assertExists()
        tag("undo").assertDoesNotExist()
        compose.onNodeWithText("0 changes waiting", substring = true).assertExists()
    }

    private val sources = mutableStateOf(emptyList<HomeSource>())
    private val filter = mutableStateOf(HomeFilter())
    private val numbered = mutableStateOf(false)
    private val drafts = Drafts()
    private lateinit var view: HomeView
    private val events = mutableListOf<String>()
    private var now = 60000L

    private val project = "project" to EntityData.Project("app", "path", null)

    private fun source(
        id: String,
        vararg entities: Pair<String, EntityData>,
        state: MachineState = connected,
    ) =
        HomeSource(
            id,
            id,
            MachineIcon.LAPTOP,
            state,
            snapshot(*entities),
            trouble = trouble(id, state),
        )

    private fun TestScope.withDrafts(source: HomeSource) =
        source.copy(
            sessions =
                MachineSessions(
                    FakeMachine(backgroundScope),
                    source.name,
                    backgroundScope,
                    MutableStateFlow(null),
                    StandardTestDispatcher(testScheduler),
                    machineId = source.id,
                    drafts = drafts,
                )
        )

    private fun show(vararg all: HomeSource) {
        sources.value = all.toList()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    val sheet = rememberSideSheet()
                    view = rememberHomeView()
                    HomePane(
                        Frame(Place.SESSIONS, null, sheet, false) {},
                        sources.value,
                        filter.value,
                        view,
                        null,
                        HomeActions(
                            { connection, session, _ -> events += "open $connection $session" },
                            rowMenu(sources.value, now) { connection, row, place ->
                                events += "open $connection ${row.id} $place"
                            },
                            { filter.value = it },
                            { events += "add $it" },
                            { events += "connection $it" },
                            Starter(false, { events += "start $it" }) {},
                            openDraft = { events += "draft $it" },
                            refresh = Refresh(false) { events += "refresh" },
                            openMission = { connection, mission, page ->
                                events += "project $connection $mission $page"
                            },
                        ),
                        numbered = numbered.value,
                        currentTime = { now },
                    )
                }
            }
        }
    }

    private fun shown() =
        compose
            .onAllNodes(hasAnyAncestor(hasTestTag("sessions")) and hasClickAction())
            .fetchSemanticsNodes()
            .sortedBy { it.positionInRoot.y }
            .mapNotNull { it.config.getOrNull(SemanticsProperties.TestTag) }
            .filter { it.startsWith("session-") }

    private fun heightWithTitle(title: String): Float {
        show(source("m", project, "s" to session(SessionState.WORKING, 10, title = title)))
        compose.waitForIdle()
        return tag("session-s").getUnclippedBoundsInRoot().let { it.bottom - it.top }.value
    }

    private suspend fun TestScope.arrangement(count: Int): FakeMachine {
        val server = buildJsonObject {
            put("id", "server")
            put("seq", 1)
            put("kind", "machine")
            putJsonObject("data") {
                put("name", "Studio")
                put("hostName", "studio")
                put("icon", "")
                put("serverId", "10000000-0000-4000-8000-000000000001")
            }
        }
        val time = System.currentTimeMillis()
        val rows =
            (1..count).map { index ->
                FakeMachine.session("s$index").sessionData {
                    put("title", "Plan $index")
                    put("lastActivity", time - index)
                    if (index <= 3) put("pinnedAt", 40 - index * 10)
                }
            }
        val fake = FakeMachine(backgroundScope, listOf(server, FakeMachine.project()) + rows)
        fake.keepsSettings()
        fake.features += listOf("session-pin-order", "restore-pin")
        openList(fake)
        flush()
        more("s1")
        tag("arrange-sessions").reach().performClick()
        tag("arrange-page").assertIsDisplayed()
        return fake
    }

    private fun arrangeRow(id: Int) = tag("arrange-m/s$id")

    private fun handle(id: Int) = compose.onNodeWithTag("handle-m/s$id", useUnmergedTree = true)

    private fun dragTo(id: Int, target: Int, after: Boolean, cancelled: Boolean = false) {
        val origin = handle(id).fetchSemanticsNode().boundsInRoot.center
        val bounds = arrangeRow(target).fetchSemanticsNode().boundsInRoot
        val y = bounds.top + bounds.height * if (after) 0.75f else 0.25f
        handle(id).performTouchInput {
            down(center)
            moveBy(Offset(0f, y - origin.y))
            if (cancelled) cancel() else up()
        }
    }

    @Test
    fun aHandleReordersOrPinsWhileTheRestOfTheRowScrolls() = runTest {
        val fake = arrangement(24)
        compose.onNodeWithText("Pinned (3)").assertIsDisplayed()
        compose.onNodeWithText("Active (21)").assertIsDisplayed()
        handle(1).assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        fun order() = app.reading.sessionPinOrder.map { it.substringAfterLast('/') }
        dragTo(3, 1, true, cancelled = true)
        assertTrue(order().isEmpty())
        dragTo(3, 1, true)
        flush()
        assertEquals(listOf("s1", "s3", "s2"), order())
        assertTrue(fake.params("sessions.pin").isEmpty())
        dragTo(4, 3, false)
        flush()
        assertEquals(listOf("s1", "s4", "s3", "s2"), order())
        assertEquals(1, fake.params("sessions.pin").size)
        fun offset() =
            tag("arrange-list")
                .fetchSemanticsNode()
                .config[SemanticsProperties.VerticalScrollAxisRange]
                .value()
        val before = offset()
        arrangeRow(3).performTouchInput { swipeUp() }
        assertTrue(offset() > before)
        compose.waitForIdle()
        assertEquals(listOf("s1", "s4", "s3", "s2"), order())
        tag("arrange-list").performScrollToKey("m/s24")
        arrangeRow(24).assertIsDisplayed()
        tap("close-arrange")
        assertEquals(
            listOf("session-s1", "session-s4", "session-s3", "session-s2"),
            shown().take(4),
        )
    }

    @Test
    fun aFullOrderDropsObsoletePinsButKeepsUndoAndAnUnavailableComputer() = runTest {
        arrangement(4)
        val desk = "10000000-0000-4000-8000-000000000001"
        val away = "20000000-0000-4000-8000-000000000002/1/gone"
        val obsolete = List(70) { "$desk/1/${10 + it}" + "é".repeat(211) }
        val second = "$desk/20/s2"
        compose.runOnIdle {
            assertTrue(app.reading.arrangeSessions(obsolete + second + away + "$desk/1/s4"))
        }
        flush()
        arrangeRow(2).performClick()
        compose.onNodeWithText("Unpin").performClick()
        flush()
        dragTo(3, 1, false)
        flush()
        assertEquals(
            listOf("$desk/10/s3", "$desk/30/s1", second, away),
            app.reading.sessionPinOrder,
        )
        tap("arrange-undo")
        flush()
        tap("close-arrange")
        assertEquals(listOf("session-s3", "session-s1", "session-s2"), shown().take(3))
    }

    @Test
    fun accessibleActionsAndRowMenusMovePinsAndUndoRestoresThePosition() = runTest {
        val fake = arrangement(4)
        fun actions(id: Int) =
            arrangeRow(id).fetchSemanticsNode().config[SemanticsActions.CustomActions]
        fun perform(id: Int, name: String) {
            val action = actions(id).single { it.label == name }
            compose.runOnIdle { assertTrue(action.action()) }
            flush()
        }
        assertEquals(listOf("Unpin", "Move down"), actions(1).map { it.label })
        assertEquals(listOf("Pin"), actions(4).map { it.label })
        perform(3, "Move up")
        compose.onNodeWithText("Plan 3, Pinned, 2 of 3").assertIsDisplayed()
        arrangeRow(3).performClick()
        compose.onNodeWithText("Move up").performClick()
        flush()
        assertEquals(listOf("Unpin", "Move down"), actions(3).map { it.label })
        perform(1, "Unpin")
        tap("arrange-undo")
        flush()
        assertEquals(2, fake.params("sessions.pin").size)
        tap("close-arrange")
        assertEquals(listOf("session-s3", "session-s1", "session-s2"), shown().take(3))
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun paletteFocusClearingAndDismissalLeaveTheFilteredListWhereItWas() {
        val rows =
            (1..30).map { "s$it" to session(SessionState.DONE, it.toLong(), title = "Plan $it") }
        filter.value = HomeFilter("studio")
        show(
            source("studio", project, *rows.toTypedArray()),
            source("desk", project, "extra" to session(SessionState.DONE, title = "Zephyr")),
        )
        tag("sessions").performScrollToKey("studio/s15")
        val before = tag("session-s15").getUnclippedBoundsInRoot().top
        compose
            .onNodeWithContentDescription("Search and run commands")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(48.dp)
            .performClick()
        val field = tag("palette-search").assertIsFocused()
        tag("palette-command/ADD_FOLDER").assertIsSelected()
        field.performTextInput("zep")
        tag("palette-session/desk/extra")
            .assertIsSelected()
            .assertHeightIsAtLeast(48.dp)
            .assertTextContains("app · desk")
        field.performTextReplacement("no-such-thing")
        compose.onNodeWithText("No matches.").assertIsDisplayed()
        tap("palette-search-clear")
        tag("palette-command/START").assertIsDisplayed()
        field.performTextInput("the")
        tag("palette-setting/appearance").assertIsDisplayed()
        dialogBack()
        field.assertDoesNotExist()
        assertEquals(before, tag("session-s15").getUnclippedBoundsInRoot().top)
        assertEquals(HomeFilter("studio"), filter.value)
        assertTrue(events.isEmpty())
        tap("command-palette")
        field.assertIsFocused()
        assertEquals("", field.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        dismissSheet("Search and run commands")
        tag("search").assertIsDisplayed()
        tag("session-filters").assertIsDisplayed()
    }

    @Test
    fun aPaletteQueryDoesNotReplaceTheConversationSearch() {
        show(source("desk", project, "s" to session(SessionState.DONE, title = "Plan")))
        tap("search")
        tag("session-search").performTextInput("pla")
        tag("session-s").assertIsDisplayed()
        tap("command-palette")
        tag("palette-search").assertIsFocused().performTextInput("xyzzy")
        dismissSheet()
        tag("session-search").assertTextContains("pla")
        tag("session-s").assertIsDisplayed()
        tag("filter-all").assertIsSelected()
        tap("session-search-close")
        tag("search").assertIsDisplayed()
    }

    @Test
    fun archiveFiveAcrossAScrollAndBringThemBackWithOneUndo() = runTest {
        val now = System.currentTimeMillis()
        val sessions =
            (1..24).map { n ->
                FakeMachine.session("s$n").sessionData {
                    put("title", "Plan $n")
                    put("lastActivity", now - n * 1000L)
                    if (n == 1) put("pinnedAt", 10)
                    if (n == 2) put("unread", true)
                }
            }
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()) + sessions)
        openList(fake)
        tag("new-session").assertIsDisplayed()
        more("s1")
        tap("menu-Select")
        tag("new-session").assertDoesNotExist()
        tag("session-s1").assertIsOn().assertHeightIsAtLeast(64.dp)
        val first = tag("session-s1").fetchSemanticsNode().config
        assertEquals("Deselect", first[SemanticsActions.OnClick].label)
        assertTrue(first.getOrNull(SemanticsActions.CustomActions).isNullOrEmpty())
        val second = tag("session-s2").assertIsOff().assertHeightIsAtLeast(64.dp)
        assertEquals("Select", second.fetchSemanticsNode().config[SemanticsActions.OnClick].label)
        second.performTouchInput { swipeLeft() }
        second.assertIsOff()
        second.performClick()
        tap("session-s3")
        compose.onNodeWithText("3 selected").assertIsDisplayed()
        val list = tag("sessions")
        list.performScrollToKey("m/s24")
        tap("session-s23")
        val last = tag("session-s24").assertIsDisplayed()
        last.performClick()
        compose.onNodeWithText("5 selected").assertIsDisplayed()
        assertTrue(
            last.getUnclippedBoundsInRoot().bottom <=
                tag("session-selection").getUnclippedBoundsInRoot().top
        )
        list.performScrollToKey("m/s1")
        tag("session-s1").assertIsOn()
        tag("session-s2").assertIsOn()
        tag("session-s3").assertIsOn()
        tag("session-s4").assertIsOff()
        tag("conversation").assertDoesNotExist()
        assertTrue(fake.params("sessions.markRead").isEmpty())
        assertTrue(fake.params("sessions.archive").isEmpty())
        tap("selection-archive")
        repeat(4) { flush() }
        tag("session-selection").assertDoesNotExist()
        tag("new-session").assertIsDisplayed()
        compose.onNodeWithText("5 sessions archived").assertIsDisplayed()
        compose.onAllNodesWithTag("undo").assertCountEquals(1)
        val ids = listOf("s1", "s2", "s3", "s23", "s24")
        assertEquals(ids.map { archiveSession(it, true).params }, fake.params("sessions.archive"))
        assertEquals(19, fake.directory.snapshot.value.home(now).recent.size)
        tap("undo")
        repeat(4) { flush() }
        val restored = fake.directory.snapshot.value.home(now).recent
        assertEquals((1..24).map { "s$it" }, restored.map { it.row.id })
        assertEquals(10L, restored.first().row.session.pinnedAt)
        assertTrue(restored[1].row.session.unread)
        assertEquals(
            ids.map { archiveSession(it, false).params },
            fake.params("sessions.archive").drop(5),
        )
        tag("undo").assertDoesNotExist()
        list.performScrollToKey("m/s1")
        tag("session-s1").assertIsDisplayed()
    }

    @Test
    fun headerSelectionStartsEmptyAndBackLeavesHomeInPlace() = runTest {
        openList(18)
        tag("search").assertIsDisplayed()
        tap("select-sessions")
        tag("select-sessions").assertDoesNotExist()
        tag("search").assertDoesNotExist()
        compose.onNodeWithText("0 selected").assertIsDisplayed()
        for (name in listOf("selection-archive", "selection-snooze", "selection-more")) tag(name)
            .assertIsNotEnabled()
            .assertHeightIsAtLeast(48.dp)
            .assertWidthIsAtLeast(48.dp)
        tag("selection-close").assertIsEnabled().assertHeightIsAtLeast(48.dp)
        tag("selection-all").assertIsEnabled().assertHeightIsAtLeast(48.dp).performClick()
        compose.onNodeWithText("18 selected").assertIsDisplayed()
        tag("sessions").performScrollToKey("m/s9")
        tag("session-s9").assertIsOn()
        tap("selection-more")
        tag("selection-PIN").assertIsEnabled().assertHeightIsAtLeast(48.dp)
        tag("selection-UNPIN").assertIsNotEnabled()
        systemBack()
        tag("selection-PIN").assertDoesNotExist()
        compose.onNodeWithText("18 selected").assertIsDisplayed()
        systemBack()
        tag("session-selection").assertDoesNotExist()
        tag("new-session").assertIsDisplayed()
        tag("search").assertIsDisplayed()
        tag("home").assertIsDisplayed()
        tap("select-sessions")
        compose.onNodeWithText("0 selected").assertIsDisplayed()
        tap("selection-all")
        tap("selection-close")
        tap("select-sessions")
        compose.onNodeWithText("0 selected").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w600dp-h900dp")
    fun selectingInASplitWindowHidesNewSessionAndKeepsAnOpenConversation() = runTest {
        val fake = openList()
        tag("start-composer").assertIsDisplayed()
        tap("select-sessions")
        tag("start-composer").assertDoesNotExist()
        tap("selection-close")
        tag("start-composer").assertIsDisplayed()
        tap("session-s1")
        flush()
        tap("select-sessions")
        tag("new-session").assertDoesNotExist()
        tap("session-s2")
        tag("session-s2").assertIsOn()
        tag("conversation").assertIsDisplayed()
        systemBack()
        tag("session-selection").assertDoesNotExist()
        tag("session-s1").assertIsSelected()
        tag("session-s2").assertIsNotSelected()
        tag("new-session").assertIsDisplayed()
        assertEquals(listOf("timeline.subscribe s1"), fake.timelineCalls())
    }

    @Test
    fun thePickerAndArchiveWarningCanBeCancelledWithoutLosingTheCheckedRows() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s2").sessionData { put("parent", "s1") })
        flush()
        tap("select-sessions")
        tap("session-s1")
        tap("selection-snooze")
        tag("snooze-own").performScrollTo().performClick()
        tag("menu-back").assertIsDisplayed().performClick()
        dismissSheet()
        tag("session-s1").assertIsOn()
        tap("selection-archive")
        compose.onNodeWithText("This also archives 1 subagent.").assertExists()
        compose
            .onNodeWithText("Archiving removes pull request watches. Undo won’t restore them.")
            .assertExists()
        tap("cancel-archive")
        tag("session-s1").assertIsOn()
        assertTrue(fake.params("sessions.snooze").isEmpty())
        assertTrue(fake.params("sessions.archive").isEmpty())
        systemBack()
        tag("session-selection").assertDoesNotExist()
    }

    @Test
    fun aCustomTimeAppliesToEverySelectedSessionAndOneUndoWakesBoth() = runTest {
        val fake = openList()
        tap("select-sessions")
        tap("selection-all")
        tap("selection-snooze")
        tag("snooze-own").performScrollTo().performClick()
        tap("snooze-while")
        tag("snooze-count").performTextReplacement("40")
        tap("snooze-MINUTES")
        val before = System.currentTimeMillis()
        tag("snooze-submit").performScrollTo().performClick()
        repeat(2) { flush() }
        tag("session-selection").assertDoesNotExist()
        compose.onNodeWithText("2 sessions snoozed").assertIsDisplayed()
        val rows = fake.directory.snapshot.value.home(before).snoozed
        assertEquals(listOf("s1", "s2"), rows.map { it.row.id })
        val time = rows.map { it.row.session.snoozedUntil }.distinct().single()
        assertTrue(checkNotNull(time) - before in 40 * 60_000L..41 * 60_000L)
        compose.onAllNodesWithTag("undo").assertCountEquals(1)
        tap("undo")
        repeat(2) { flush() }
        assertTrue(fake.directory.snapshot.value.home(before).snoozed.isEmpty())
        assertEquals(4, fake.params("sessions.snooze").size)
        tag("undo").assertDoesNotExist()
    }

    @Test
    fun moreCountsPinAndUnpinAndOffersWakeOnlyWithSnoozedRows() = runTest {
        val fake = openList(3)
        val time = System.currentTimeMillis()
        fake.change(FakeMachine.session("s1").sessionData { put("pinnedAt", 7) })
        fake.change(FakeMachine.session("s2").sessionData { put("lastActivity", time) })
        fake.change(FakeMachine.session("s3").sessionData { put("snoozedUntil", time + 3600000) })
        flush()
        tap("select-sessions")
        tap("selection-all")
        compose.onNodeWithText("2 selected").assertIsDisplayed()
        tap("selection-more")
        compose.onNodeWithText("Pin (1)").assertIsEnabled()
        compose.onNodeWithText("Unpin (1)").assertIsEnabled()
        tag("selection-WAKE").assertDoesNotExist()
        dismissSheet()
        tap("snoozed")
        tap("selection-all")
        compose.onNodeWithText("3 selected").assertIsDisplayed()
        tap("selection-more")
        compose.onNodeWithText("Wake now (1)").performClick()
        flush()
        compose.onNodeWithText("1 session woken, 2 skipped").assertExists()
        tap("undo")
        flush()
        assertEquals("s3", fake.directory.snapshot.value.home(time).snoozed.single().row.id)
    }

    private val longTitle = "Move the settings of the project to a page of their own"

    private fun SemanticsNodeInteraction.textLayout(): TextLayoutResult {
        val layouts = mutableListOf<TextLayoutResult>()
        performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        return layouts.single()
    }

    @Test
    fun onlyOrdinaryWritingMarksASessionEvenWhileEditingAnotherMessage() = runTest {
        val key = DraftKey("studio", "s")
        val file = Attachment("f", AttachmentKind.FILE, "notes.txt", 18, null)
        val question = Question("When?", null, emptyList(), false, true)
        drafts.answers.keep(
            AnswerKey("studio", "s", "epoch", "ask", 1),
            RequestDetails.Questions(listOf(question)),
            listOf(Response(written = Draft("Now"))),
        )
        drafts[key.copy(request = "ask")] = Draft("An answer")
        drafts[DraftKey("studio", SIDE_CHAT_PREFIX + "s")] = Draft("Aside")
        drafts.work.follow("studio", "s") { WrittenWork(message = "A file change") }
        drafts.outbox.change(key) { listOf(UnsentMessage("later", 1, Draft("Waiting").saved())) }
        drafts[key] = Draft("Put this aside")
        assertNull(drafts.exchange(key))
        assertEquals(1, drafts.kept(key).size)
        show(
            withDrafts(source("studio", project, "s" to session(SessionState.DONE, title = "Box")))
        )
        fun checkMark(marked: Boolean) {
            val line = if (marked) "Draft · app" else "app"
            val prefix = if (marked) "Draft, " else ""
            compose.onNodeWithText(line, useUnmergedTree = true).assertIsDisplayed()
            tag("session-s")
                .assertContentDescriptionEquals("${prefix}\u2068Box\u2069, app, agent, Done")
        }
        checkMark(false)
        drafts[key] = Draft(" \t\n ")
        checkMark(false)
        drafts[key] = Draft(attachments = listOf(file))
        checkMark(false)
        for (sent in listOf(true, false)) {
            drafts[key] = Draft()
            assertTrue(drafts.beginEdit(key, "old", Draft("Editing"), sent))
            drafts[key] = Draft("Revised")
            checkMark(false)
            drafts.dropEdit(key)
            drafts[key] = Draft("Original")
            checkMark(true)
            assertTrue(drafts.beginEdit(key, "old", Draft("Editing"), sent))
            drafts[key] = Draft()
            checkMark(true)
            drafts.dropEdit(key)
            checkMark(true)
            assertNull(drafts.exchange(key))
            checkMark(false)
        }
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun theListFollowsTheOpenBoxThroughAFailedSendAndASuccessfulRetry() = runTest {
        val fake = openList(1)
        tap("session-s1")
        flush()
        val key = DraftKey("m", "s1")
        val row = tag("session-s1")
        val mark = hasContentDescription("Draft", substring = true)
        row.assertIsSelected().assert(!mark)
        val box = tag("message")
        box.performTextReplacement("Check this")
        row.assert(mark)
        fun send(attempt: Int) {
            tap("send")
            compose.waitUntil(10000) {
                testScheduler.runCurrent()
                fake.params("sessions.send").size == attempt && app.drafts.outbox[key].isEmpty()
            }
        }
        fake.failNext("sessions.send", "session_busy", "Still busy")
        send(1)
        box.assertTextContains("Check this")
        row.assert(mark)
        send(2)
        box.assertTextContains("")
        row.assert(!mark)
    }

    @Test
    fun draftsLeaveGroupsAndKeyboardPlacesAloneAndOnlySessionTitlesMatch() = runTest {
        val key = DraftKey("studio", "asks")
        val start = DraftKey("studio", null)
        show(
            withDrafts(
                source(
                    "studio",
                    project,
                    "asks" to session(SessionState.NEEDS_YOU, 10, "approval", longTitle),
                    "pinned" to session(SessionState.DONE, 0).copy(pinnedAt = 1),
                    "unread" to session(SessionState.DONE, 30).copy(unread = true),
                    "done" to session(SessionState.DONE, 40),
                )
            )
        )
        val before = shown()
        val places = view.places
        assertEquals(
            listOf("session-asks", "session-pinned", "session-done", "session-unread"),
            before,
        )
        for (place in places) drafts[DraftKey("studio", place.session)] = Draft("Giraffe")
        drafts[start] = Draft("Giraffe sketch")
        assertEquals(before, shown())
        val unsent = tag("draft-studio").assertTextEquals("Giraffe sketch", "Draft")
        val needs = compose.onNode(hasText("Needs you") and isHeading())
        assertTrue(unsent.getUnclippedBoundsInRoot().bottom <= needs.getUnclippedBoundsInRoot().top)
        for (name in listOf("row-pin", "row-new", "row-needs")) mark(name).assertIsDisplayed()
        compose.onNodeWithText("1m", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText(longTitle, useUnmergedTree = true).assertIsDisplayed()
        compose
            .onNodeWithText("Draft · app · Asks for an approval", useUnmergedTree = true)
            .assertIsDisplayed()
        tag("session-asks")
            .assertContentDescriptionContains("Draft", substring = true)
            .assertContentDescriptionContains("Needs you: Approval", substring = true)
        numbered.value = true
        assertEquals(listOf("asks 1", "pinned 2", "done 3", "unread 4"), numbers())
        assertEquals(places, view.places)
        compose.onAllNodesWithTag("row-place", useUnmergedTree = true).assertCountEquals(4)
        tap("search")
        tag("draft-studio").assertDoesNotExist()
        compose.onNodeWithText("Unsent").assertDoesNotExist()
        search("settings")
        tag("session-asks")
            .assertContentDescriptionContains("Draft", substring = true)
            .performClick()
        assertEquals(listOf("open studio asks"), events)
        drafts[key] = Draft()
        tag("session-asks").assert(!hasContentDescription("Draft", substring = true))
        search("Giraffe")
        tag("sessions").assertDoesNotExist()
        tap("session-search-close")
        assertEquals(before, shown())
        assertEquals(places, view.places)
    }

    @Test
    @Config(qualifiers = "w320dp-h800dp-mdpi")
    fun aDraftLeavesRoomForTheTitleAndApprovalOnANarrowPhone() = runTest {
        val folder = "North garden maintenance"
        drafts[DraftKey("studio", "asks")] = Draft("Check the gate")
        show(
            withDrafts(
                source(
                    "studio",
                    "project" to EntityData.Project(folder, "/garden", null),
                    "asks" to session(SessionState.NEEDS_YOU, 10, "approval", longTitle),
                )
            )
        )
        val title = compose.onNodeWithText(longTitle, useUnmergedTree = true).assertIsDisplayed()
        val dot = mark("row-needs").assertIsDisplayed()
        assertTrue(title.textLayout().isLineEllipsized(0))
        assertTrue(title.getUnclippedBoundsInRoot().right <= dot.getUnclippedBoundsInRoot().left)
        val detail =
            compose
                .onNodeWithText("Draft · $folder · Asks for an approval", useUnmergedTree = true)
                .assertIsDisplayed()
        assertTrue(title.getUnclippedBoundsInRoot().bottom <= detail.getUnclippedBoundsInRoot().top)
        val layout = detail.textLayout()
        assertTrue(layout.lineCount > 1)
        assertFalse(layout.hasVisualOverflow)
        assertFalse(layout.isLineEllipsized(layout.lineCount - 1))
    }

    @Test
    fun unsentRowsFollowFolderAndComputerFiltersWithNoSessions() = runTest {
        val studio = DraftKey("studio", null)
        val attic = DraftKey("attic", null)
        val file = Attachment("f", AttachmentKind.FILE, "notes.txt", 18, null)
        drafts[studio] = Draft("   \n\t")
        drafts[attic] = Draft(attachments = listOf(file))
        val site = "site" to EntityData.Project("Web", "/site", null)
        show(withDrafts(source("studio", project, site)), withDrafts(source("attic", project)))
        val heading = compose.onNode(hasText("Unsent") and isHeading())
        val empty = compose.onNodeWithText("No sessions yet. Start one below.")
        heading.assertDoesNotExist()
        empty.assertIsDisplayed()
        drafts.belongsTo(studio, Origin("site"))
        drafts[studio] = Draft("Plan a release")
        drafts.belongsTo(attic, Origin("project"))
        drafts[attic] = Draft("Edit the docs")
        heading.assertIsDisplayed()
        empty.assertDoesNotExist()
        val first = tag("draft-studio").assertTextEquals("Plan a release", "Draft · Web · studio")
        val second = tag("draft-attic").assertTextEquals("Edit the docs", "Draft · app · attic")
        first.assertHeightIsAtLeast(64.dp).assertHasClickAction()
        val config = first.fetchSemanticsNode().config
        assertEquals("Open draft", config[SemanticsActions.OnClick].label)
        assertNull(config.getOrNull(SemanticsActions.OnLongClick))
        assertNull(config.getOrNull(SemanticsActions.CustomActions))
        assertTrue(view.places.isEmpty())
        first.performClick()
        second.performClick()
        assertEquals(listOf("draft studio", "draft attic"), events)
        filter.value = HomeFilter("studio")
        first.assertIsDisplayed()
        second.assertDoesNotExist()
        val folder =
            ProjectFilter("joined", "app", mapOf("studio" to "project", "attic" to "project"))
        filter.value = HomeFilter(project = folder)
        first.assertDoesNotExist()
        second.assertIsDisplayed()
        drafts.belongsTo(studio, Origin("project"))
        first.assertTextEquals("Plan a release", "Draft · app · studio")
        drafts.belongsTo(attic, Origin(NO_FOLDER))
        second.assertDoesNotExist()
        drafts[studio] = Draft()
        heading.assertDoesNotExist()
        compose.onNodeWithText("No sessions in app.").assertIsDisplayed()
        tap("chip-project")
        second.assertTextEquals("Edit the docs", "Draft · No folder · attic")
        drafts[attic] = Draft()
        heading.assertDoesNotExist()
        empty.assertIsDisplayed()
    }

    @Test
    fun aDraftShowsJustTheFirstNonblankLineWithHiddenValuesProtected() = runTest {
        val key = DraftKey("studio", null)
        val token = "sk-" + "w".repeat(24)
        drafts[key] = Draft(" \r\n\t\n  Report $token \u202e  \nLater words")
        show(withDrafts(source("studio", project)))
        val row = tag("draft-studio")
        row.assertTextEquals("Report sk-••••••••wwww hidden character U+202E", "Draft")
        for (hidden in listOf(token, "Later words")) compose
            .onNodeWithText(hidden, substring = true, useUnmergedTree = true)
            .assertDoesNotExist()
        drafts[key] = Draft(longTitle.repeat(3))
        val title = compose.onNodeWithText(longTitle.repeat(3), useUnmergedTree = true)
        assertEquals(
            16.dp,
            title.getUnclippedBoundsInRoot().left - row.getUnclippedBoundsInRoot().left,
        )
        assertTrue(title.textLayout().isLineEllipsized(0))
        drafts[key] = Draft("   \n")
        row.assertDoesNotExist()
        compose.onNodeWithText("Unsent").assertDoesNotExist()
    }

    @Test
    fun aLongTitleStaysOnOneLine() {
        assertEquals(heightWithTitle("Short"), heightWithTitle(longTitle), 0.5f)
    }

    @Test
    @Config(fontScale = 2f)
    fun aLongTitleWrapsWithLargeText() {
        assertTrue(heightWithTitle(longTitle) > heightWithTitle("Short") + 40)
    }

    @Test
    fun nothingIsSaidOfAConnectionWhileItsServerIsInstalled() {
        val connecting =
            source("studio", state = MachineState.Connecting(person = false))
                .copy(directory = DirectorySnapshot(null, emptyMap()))
        show(connecting)
        compose.onNodeWithText("Connecting…").assertExists()
        show(connecting.copy(installs = true))
        compose.onNodeWithText("Connecting…").assertDoesNotExist()
        compose.onNodeWithText("Sessions appear here", substring = true).assertDoesNotExist()
    }

    @Test
    fun oneListHoldsEveryConnectionAndNamesThemOnlyWhenThereAreSeveral() {
        val here = source("studio", project, "s" to session(SessionState.DONE, 10, title = "Old"))
        show(here)
        val one = compose.onNodeWithContentDescription("\u2068Old\u2069, app, agent, Done")
        one.assertIsDisplayed()
        compose.onNodeWithText("studio", useUnmergedTree = true).assertDoesNotExist()
        sources.value =
            listOf(here, source("attic", project, "s" to session(SessionState.WORKING, 20)))
        one.assertDoesNotExist()
        compose
            .onNodeWithContentDescription("\u2068New session\u2069, app, agent, Working, on attic")
            .performClick()
        compose
            .onNodeWithContentDescription("\u2068Old\u2069, app, agent, Done, on studio")
            .performClick()
        assertEquals(listOf("open attic s", "open studio s"), events)
        assertControls()
    }

    @Test
    fun aConnectionInTroubleKeepsItsSessionsAndTheirColoursAndIsNamed() {
        val away = MachineState.Reconnecting(0, "offline")
        val row = "s" to session(SessionState.WORKING, 10, title = "Last")
        show(source("studio", project), source("attic", project, row, state = away))
        compose
            .onNodeWithContentDescription(
                "\u2068Last\u2069, app, agent, Working, attic is not connected"
            )
            .assertIsDisplayed()
        mark("row-working").assertExists()
        mark("row-away").assert(hasAnyDescendant(hasText("attic")))
    }

    @Test
    fun theLineUnderAKeptListNamesConnectionsOnceAnotherAnswered() {
        val office = source("office", project, "s" to session(SessionState.DONE, 10))
        val kept = office.copy(directory = office.directory.copy(cursor = null))
        val silent = source("attic").copy(directory = DirectorySnapshot(null, emptyMap()))
        show(kept, silent)
        compose.onNodeWithText("Not up to date").assertIsDisplayed()
        sources.value = listOf(kept, source("attic", project))
        compose.onNodeWithText("Not up to date · office").assertIsDisplayed()
        sources.value = listOf(office, source("attic", project))
        compose.onNodeWithText("Not up to date", substring = true).assertDoesNotExist()
    }

    private fun mark(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true)

    @Test
    fun aRowHasTheProjectOneSentenceAndOneMark() {
        val pull = SessionPull(7, "open", "failed", 1, 0, null, false)
        fun line(text: String) = SessionLine(SessionLineKind.STEP, text)
        show(
            source(
                "studio",
                project,
                "a" to
                    session(SessionState.NEEDS_YOU, 0, "approval")
                        .copy(line = SessionLine(SessionLineKind.REQUEST, "Wants to run git push")),
            )
        )
        fun change(session: EntityData.Session) {
            sources.value = listOf(source("studio", project, "a" to session))
        }
        compose
            .onNodeWithText("app · Wants to run git push", useUnmergedTree = true)
            .assertIsDisplayed()
        mark("row-needs").assertIsDisplayed()
        compose.onNodeWithText("1m", useUnmergedTree = true).assertDoesNotExist()
        change(session(SessionState.WORKING).copy(line = line("Runs the tests"), pinnedAt = 1))
        compose.onNodeWithText("app · Runs the tests", useUnmergedTree = true).assertIsDisplayed()
        mark("row-working").assertIsDisplayed()
        mark("row-pin").assertIsDisplayed()
        mark("row-pull").assertDoesNotExist()
        change(session(SessionState.DONE).copy(unread = true, pullRequest = pull))
        compose.onNodeWithText("app", useUnmergedTree = true).assertIsDisplayed()
        mark("row-new").assertIsDisplayed()
        mark("row-pull").assertIsDisplayed()
        change(session(SessionState.DONE))
        compose.onNodeWithText("1m", useUnmergedTree = true).assertIsDisplayed()
        for (word in listOf("Done", "Idle", "Stopped")) compose
            .onNodeWithText(word, substring = true, useUnmergedTree = true)
            .assertDoesNotExist()
    }

    @Test
    fun earlierSessionsFoldAndTheSearchAndAProjectShowThem() {
        now = 3 * 24 * 60 * 60 * 1000L
        val old = "old" to session(SessionState.DONE, 10)
        val older = "older" to session(SessionState.DONE, 9)
        show(source("studio", project, old, older, "today" to session(SessionState.DONE, now)))
        assertEquals(listOf("session-today"), shown())
        val earlier = tag("earlier").assertTextEquals("Earlier", "2").assertHeightIsAtLeast(48.dp)
        earlier.assert(hasStateDescription("Collapsed")).performClick()
        assertEquals(listOf("session-today", "session-old", "session-older"), shown())
        earlier.assert(hasStateDescription("Expanded")).performClick()
        assertEquals(listOf("session-today"), shown())
        tap("search")
        assertEquals(listOf("session-today", "session-old", "session-older"), shown())
        tag("earlier").assertDoesNotExist()
        tap("project-project")
        tap("session-search-close")
        assertEquals(listOf("session-today", "session-old", "session-older"), shown())
        tap("chip-project")
        assertEquals(listOf("session-today"), shown())
    }

    @Test
    fun earlierSessionsOpenByThemselvesWhenThereAreNoOthers() {
        now = 3 * 24 * 60 * 60 * 1000L
        val old = "old" to session(SessionState.DONE, 10)
        val older = "older" to session(SessionState.DONE, 9)
        show(source("studio", project, old, older))
        assertEquals(listOf("session-old", "session-older"), shown())
        val today = "today" to session(SessionState.DONE, now)
        sources.value = listOf(source("studio", project, old, older, today))
        assertEquals(listOf("session-today", "session-old", "session-older"), shown())
        sources.value = listOf(source("studio", project, old, older))
        assertEquals(listOf("session-old", "session-older"), shown())
        tap("earlier")
        assertEquals(emptyList<String>(), shown())
    }

    /** Which rows show a number now, as "a 1". */
    private fun numbers(): List<String> {
        val number = SemanticsMatcher.keyIsDefined(SemanticsProperties.Text)
        return shown().mapNotNull { row ->
            compose
                .onAllNodes(
                    number and
                        hasAnyAncestor(hasTestTag("row-place")) and
                        hasAnyAncestor(hasTestTag(row)),
                    useUnmergedTree = true,
                )
                .fetchSemanticsNodes()
                .firstOrNull()
                ?.let {
                    val text = it.config[SemanticsProperties.Text].single().text
                    "${row.removePrefix("session-")} $text"
                }
        }
    }

    @Test
    fun theNumbersCountTheRowsOfTheListWithoutThoseBelowOthersOrInAClosedFold() {
        val studio = "1f0e2d3c-4b5a-4968-8778-695a4b3c2d1e"
        now = 3 * 24 * 60 * 60 * 1000L
        show(
            source(
                    "studio",
                    project,
                    "private" to EntityData.Project("Private", "path", null, withoutFolder = true),
                    "asks" to session(SessionState.NEEDS_YOU, now),
                    "top" to session(SessionState.DONE, now),
                    "alone" to session(SessionState.DONE, now).copy(project = "private"),
                    "old" to session(SessionState.DONE, 10),
                    "asleep" to session(SessionState.DONE, now).copy(snoozedUntil = now + 1000),
                )
                .copy(computer = studio),
            source(
                "attic",
                project,
                "below" to
                    session(SessionState.WORKING, now).copy(startedBy = "away-from:$studio:top"),
            ),
        )
        val list = listOf("asks", "top", "below", "alone").map { "session-$it" }
        assertEquals(list, shown())
        val before = tag("session-top").getUnclippedBoundsInRoot()
        val said =
            tag("session-top").fetchSemanticsNode().config[SemanticsProperties.ContentDescription]
        assertEquals(emptyList<String>(), numbers())
        numbered.value = true
        assertEquals(listOf("asks 1", "top 2", "alone 3"), numbers())
        assertEquals(before, tag("session-top").getUnclippedBoundsInRoot())
        assertEquals(
            said,
            tag("session-top").fetchSemanticsNode().config[SemanticsProperties.ContentDescription],
        )
        tap("earlier")
        tap("snoozed")
        assertEquals(listOf("asks 1", "top 2", "alone 3", "old 4"), numbers())
        assertEquals(listOf("asks", "top", "alone", "old"), view.places.map { it.session })
        filter.value = HomeFilter("attic")
        assertEquals(listOf("below 1"), numbers())
    }

    @Test
    fun onlyTheFirstNineRowsHaveANumberAndNoneDuringASearch() {
        val rows = (1..11).map { "s$it" to session(SessionState.DONE, 100L - it) }
        show(source("studio", project, *rows.toTypedArray()))
        numbered.value = true
        assertEquals((1..9).map { "s$it $it" }, numbers())
        tap("search")
        assertEquals(emptyList<String>(), numbers())
        tag("session-search").performTextInput("garden")
        compose.waitForIdle()
        assertEquals(11, view.places.size)
        tap("session-search-close")
        assertEquals(9, numbers().size)
    }

    @Test
    @Config(fontScale = 2f, qualifiers = "w320dp-h700dp")
    fun aRowKeepsItsSizeWithANumberInTheLargestText() {
        show(
            source(
                "studio",
                project,
                "asks" to session(SessionState.NEEDS_YOU, 30, title = longTitle),
                "done" to session(SessionState.DONE, 20, title = longTitle),
            )
        )
        val names = listOf("session-asks", "session-done")
        fun sizes() = names.map { tag(it).getUnclippedBoundsInRoot() }
        val before = sizes()
        numbered.value = true
        assertEquals(before, sizes())
        assertEquals(listOf("asks 1", "done 2"), numbers())
        val marks = compose.onAllNodesWithTag("row-place", useUnmergedTree = true)
        for ((index, name) in names.withIndex()) {
            val mark = marks[index].assertIsDisplayed().getUnclippedBoundsInRoot()
            val row = tag(name).getUnclippedBoundsInRoot()
            assertTrue(mark.top >= row.top && mark.bottom <= row.bottom)
            assertTrue(mark.right <= row.right)
        }
    }

    @Test
    fun theListRefreshesWithoutAPull() {
        show(source("studio", project, "s" to session(SessionState.DONE, 10)))
        val action = tag("sessions").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        assertEquals(listOf("Refresh"), action.map { it.label })
        compose.runOnIdle { action.single().action() }
        assertEquals(listOf("refresh"), events)
        tag("sessions").performTouchInput { swipeDown() }
        assertEquals(listOf("refresh", "refresh"), events)
    }

    @Test
    fun theSearchLooksAtEveryConnectionAndSaysWhenNothingMatches() {
        show(
            source(
                "studio",
                project,
                "a" to session(SessionState.DONE, 30, title = "Retry uploads"),
                "b" to session(SessionState.NEEDS_YOU, 20, title = "Release notes"),
            ),
            source("attic", project, "c" to session(SessionState.DONE, 10, title = "Upload icons")),
        )
        tap("search")
        tag("session-search").assertIsFocused().performTextInput("upload")
        assertEquals(listOf("session-a", "session-c"), shown())
        compose.onNodeWithText("Needs you").assertDoesNotExist()
        tag("session-search").performTextReplacement("garden")
        assertEquals(emptyList<String>(), shown())
        compose.onNodeWithText("Nothing has “garden” in it", substring = true).assertIsDisplayed()
        tap("session-search-close")
        tag("session-search").assertDoesNotExist()
        assertEquals(listOf("session-b", "session-a", "session-c"), shown())
    }

    @Test
    fun filtersAreChipsThatCanBeRemoved() {
        show(
            source(
                "studio",
                project,
                "other" to EntityData.Project("site", "path", null),
                "a" to session(SessionState.DONE, 30),
                "b" to session(SessionState.NEEDS_YOU, 20).copy(project = "other"),
            ),
            source("attic", project, "c" to session(SessionState.NEEDS_YOU, 10)),
        )
        assertEquals(listOf("session-b", "session-c", "session-a"), shown())
        compose.onNodeWithText("Needs you").assertIsDisplayed()
        compose.onNodeWithText("Recent").assertIsDisplayed()
        tag("chip-connection").assertDoesNotExist()
        tap("search")
        tag("filter-all").assertIsSelected()
        compose.onAllNodesWithTag("project-project").assertCountEquals(2)
        tap("filter-studio")
        compose.onAllNodesWithTag("project-project").assertCountEquals(1)
        assertEquals(listOf("session-b", "session-a"), shown())
        tag("project-other").performScrollTo().performClick().assertIsSelected()
        assertEquals(listOf("session-b"), shown())
        assertControls()
        tap("session-search-close")
        assertEquals(listOf("session-b"), shown())
        tag("chip-project").assertContentDescriptionEquals("Remove filter: site")
        assertControls()
        tap("chip-project")
        assertEquals(listOf("session-b", "session-a"), shown())
        tap("chip-connection")
        assertEquals(listOf("session-b", "session-c", "session-a"), shown())
    }

    private fun folder(name: String, path: String = "/$name", shared: String? = null) =
        EntityData.Project(name, path, null, sharedKey = shared)

    private fun openFilters() {
        tap("session-filters")
        compose
            .onNode(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "Show only"))
            .assertExists()
    }

    @Test
    fun theFiltersButtonIsThereWithAChoiceAndWhileAFilterIsOn() {
        val row = "s" to session(SessionState.DONE, 10)
        show(source("studio", project, row))
        tag("session-filters").assertDoesNotExist()
        sources.value = listOf(source("studio", project, "site" to folder("site"), row))
        tag("session-filters").assertContentDescriptionEquals("Filters")
        sources.value = listOf(source("studio", project, row), source("attic", project))
        tag("session-filters").assertContentDescriptionEquals("Filters")
        assertControls()
        filter.value = HomeFilter(project = ProjectFilter("p", "app", mapOf("studio" to "project")))
        sources.value = listOf(source("studio", project, row))
        tag("session-filters").assertContentDescriptionEquals("Filters on")
        tap("search")
        tag("session-filters").assertDoesNotExist()
    }

    @Test
    fun theSheetLimitsTheListAndSharesItsFilterWithTheChips() {
        show(
            source(
                "studio",
                project,
                "site" to folder("site", shared = "k"),
                "a" to session(SessionState.DONE, 30),
                "b" to session(SessionState.DONE, 20).copy(project = "site"),
            ),
            source(
                "attic",
                "web" to folder("site", shared = "k"),
                "c" to session(SessionState.DONE, 10).copy(project = "web"),
            ),
        )
        openFilters()
        assertEquals(listOf("start false"), events)
        for (title in listOf("Computer", "Folder")) compose
            .onNode(hasText(title) and isHeading())
            .assertExists()
        assertControls()
        tag("show-all-computers").assertIsSelected()
        tag("show-all-folders").assertIsSelected()
        tag("show-folder-shared:k").assertTextEquals("site", "studio, attic").performClick()
        compose.onNode(openSheet).assertDoesNotExist()
        assertEquals(listOf("session-b", "session-c"), shown())
        tag("chip-project").assertContentDescriptionEquals("Remove filter: site")
        tag("session-filters").assertContentDescriptionEquals("Filters on")
        openFilters()
        tag("show-folder-shared:k").assertIsSelected()
        tag("show-all-folders").assertIsNotSelected()
        tap("show-computer-attic")
        assertEquals(listOf("session-c"), shown())
        tag("chip-connection").assertContentDescriptionEquals("Remove filter: attic")
        tag("chip-project").assertExists()
        openFilters()
        tag("show-folder-studio/project").assertDoesNotExist()
        tag("show-computer-attic").assertIsSelected().performClick()
        assertEquals(listOf("session-c"), shown())
        tap("search")
        tag("filter-attic").assertIsSelected()
        tag("project-web").assertIsSelected()
        tap("session-search-close")
        openFilters()
        tap("show-all-computers")
        assertEquals(listOf("session-b", "session-c"), shown())
        openFilters()
        tap("show-all-folders")
        assertEquals(HomeFilter(), filter.value)
        assertEquals(listOf("session-a", "session-b", "session-c"), shown())
    }

    @Test
    fun anotherComputerTakesAFolderAwayThatItDoesNotHave() {
        show(source("studio", project, "site" to folder("site")), source("attic", project))
        filter.value =
            HomeFilter("studio", ProjectFilter("studio/site", "site", mapOf("studio" to "site")))
        openFilters()
        tap("show-computer-attic")
        assertEquals(HomeFilter("attic"), filter.value)
    }

    @Test
    fun aFolderTheComputersDoNotNameYetIsInTheSheetAndCanBeTakenAway() {
        val silent = source("studio").copy(directory = DirectorySnapshot(null, emptyMap()))
        show(silent)
        filter.value =
            HomeFilter(project = ProjectFilter("shared:k", "site", mapOf("studio" to "site")))
        openFilters()
        tag("show-all-computers").assertDoesNotExist()
        tag("show-folder-shared:k").assertTextEquals("site").assertIsSelected().performClick()
        assertTrue(filter.value.active)
        openFilters()
        tap("show-all-folders")
        assertEquals(HomeFilter(), filter.value)
    }

    @Test
    fun foldersWithOneNameShowTheirPaths() {
        val notes =
            arrayOf(
                "work" to folder("notes", "/home/sam/work/notes"),
                "old" to folder("notes", "/home/sam/old/notes"),
            )
        val laptop = source("laptop", "a" to folder("atlas", shared = "k"), *notes)
        show(laptop, source("office", "b" to folder("atlas", shared = "k")))
        openFilters()
        tag("show-folder-shared:k").assertTextEquals("atlas", "laptop, office")
        tag("show-folder-laptop/work").assertTextEquals("notes", "laptop · /home/sam/work/notes")
        tag("show-folder-laptop/old").assertTextEquals("notes", "laptop · /home/sam/old/notes")
        sources.value = listOf(laptop)
        tag("show-folder-shared:k").assertTextEquals("atlas")
        tag("show-folder-laptop/work").assertTextEquals("notes", "/home/sam/work/notes")
        compose.onNodeWithText("Computer").assertDoesNotExist()
    }

    @Test
    fun foldersInAnOlderListWithoutPathsStillHaveDifferentLabels() {
        val old = source("laptop", "a" to folder("notes", ""), "b" to folder("notes", ""))
        show(old.copy(directory = old.directory.copy(cursor = null)))
        openFilters()
        tag("show-folder-laptop/a").assertTextEquals("notes", "Folder ID a")
        tag("show-folder-laptop/b").assertTextEquals("notes", "Folder ID b")
    }

    @Test
    fun aChoiceInTheSheetTakesTheListToItsTop() {
        val rows = (1..40).map { "s$it" to session(SessionState.DONE, it.toLong()) }
        show(source("studio", project, *rows.toTypedArray()), source("attic", project))
        tag("sessions").performScrollToKey("studio/s5")
        tag("session-s40").assertDoesNotExist()
        openFilters()
        tap("show-computer-studio")
        tag("session-s40").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp", fontScale = 2f)
    fun theSheetScrollsOnASmallPhoneWithLargeText() {
        val folders = (1..12).map { "f$it" to folder("folder $it") }
        show(source("studio", *folders.toTypedArray()), source("attic", project))
        openFilters()
        assertControls()
        val last = hasTestTag("show-folder-studio/f9")
        compose
            .onNode(hasScrollToNodeAction() and hasAnyAncestor(openSheet))
            .performScrollToNode(last)
        compose.onNode(last).assertIsDisplayed().performClick()
        assertEquals("folder 9", filter.value.project?.name)
    }

    @Test
    fun theListFollowsTimeAndTheDirectory() {
        show(source("saved"))
        compose.onNodeWithText("Add a folder on saved to start a session.").assertIsDisplayed()
        tap("first-project")
        assertEquals(listOf("add saved"), events)
        fun change(snoozed: Long?) {
            sources.value =
                listOf(
                    source(
                        "saved",
                        project,
                        "s" to session(SessionState.DONE).copy(snoozedUntil = snoozed),
                    )
                )
        }
        change(null)
        tag("session-s").assertIsDisplayed()
        compose.onNodeWithText("1m", useUnmergedTree = true).assertExists()
        now += 60000L
        compose.mainClock.advanceTimeBy(60000)
        compose.onNodeWithText("2m", useUnmergedTree = true).assertExists()
        compose.runOnIdle { change(now + 1000) }
        tag("session-s").assertDoesNotExist()
        tag("snoozed").assertTextEquals("Snoozed", "1").assertHeightIsAtLeast(48.dp).performClick()
        tag("session-s").assertIsDisplayed()
        now += 1000
        compose.mainClock.advanceTimeBy(1000)
        tag("snoozed").assertDoesNotExist()
        tag("session-s").assertIsDisplayed()
        now -= 1000
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        tag("snoozed").assertExists()
    }

    @Test
    fun aNewSessionShowsAboveAListThatWasAtItsTop() {
        fun rows(count: Int) = (1..count).map { "s$it" to session(SessionState.DONE, it.toLong()) }
        show(source("saved", project, *rows(40).toTypedArray()))
        tag("session-s40").assertIsDisplayed()
        sources.value = listOf(source("saved", project, *rows(41).toTypedArray()))
        tag("session-s41").assertIsDisplayed()
        tag("sessions").performScrollToKey("saved/s20")
        sources.value = listOf(source("saved", project, *rows(42).toTypedArray()))
        tag("session-s20").assertIsDisplayed()
        tag("session-s42").assertDoesNotExist()
    }

    private val shop =
        arrayOf(
            project,
            "shop" to mission("The new shop", needsYou = 2),
            "old" to mission("Old shop", archivedAt = 30).copy(session = null),
            "chat" to session(SessionState.DONE, 50, title = "Plan").of("shop"),
            "window" to missionThread("shop", "Fix the shop window", session = "worker"),
            "rules" to missionThread("shop", "Shop rules", MissionThreadState.SUGGESTED),
            "worker" to session(SessionState.WORKING, 40, title = "Work").of("shop", "window"),
            "before" to session(SessionState.DONE, 20, title = "Shop try").of("shop", "window"),
            "mine" to session(SessionState.DONE, 30, title = "Shop notes"),
        )

    private fun search(words: String) {
        if (compose.onAllNodesWithTag("search").fetchSemanticsNodes().isNotEmpty()) tap("search")
        tag("session-search").performTextReplacement(words)
        compose.waitForIdle()
        events.clear()
    }

    private fun inList(name: String): SemanticsNodeInteraction {
        tag("sessions").performScrollToNode(hasTestTag(name))
        return tag(name)
    }

    @Test
    fun aThreadWithASessionShowsItsDraftInSearch() = runTest {
        drafts[DraftKey("studio", "worker")] = Draft("Check measurements")
        show(withDrafts(source("studio", *shop)))
        search("shop")
        inList("session-worker").assertContentDescriptionContains("Draft", substring = true)
        compose.onNodeWithText("Draft · The new shop", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun theSearchFindsProjectsAndTheirThreadsAboveTheSessions() {
        show(source("studio", *shop))
        search("shop")
        val order =
            compose
                .onAllNodes(hasAnyAncestor(hasTestTag("sessions")) and hasClickAction())
                .fetchSemanticsNodes()
                .sortedBy { it.positionInRoot.y }
                .mapNotNull { it.config.getOrNull(SemanticsProperties.TestTag) }
        assertEquals(
            listOf(
                "found-project-shop",
                "found-project-old",
                "found-thread-rules",
                "session-worker",
                "session-mine",
                "session-before",
            ),
            order,
        )
        for (title in listOf("Projects", "Threads", "Sessions")) compose
            .onNode(hasText(title) and isHeading())
            .assertExists()
        tag("found-project-shop").assert(hasText("2 for you")).assertHeightIsAtLeast(56.dp)
        tag("found-project-old").assert(hasText("Archived"))
        tag("found-thread-rules").assert(hasText("The new shop")).assert(hasText("Suggested"))
        inList("session-worker")
            .assertContentDescriptionContains("Fix the shop window", substring = true)
            .assertContentDescriptionContains(", The new shop, agent, Working", substring = true)
        inList("session-before").assertContentDescriptionContains("The new shop", substring = true)
        compose.onNodeWithText("The new shop · app", useUnmergedTree = true).assertExists()
        inList("session-worker").performClick()
        for (name in
            listOf("found-project-shop", "found-project-old", "found-thread-rules")) inList(name)
            .performClick()
        assertEquals(
            listOf(
                "open studio worker",
                "project studio shop null",
                "project studio old null",
                "project studio shop $OVERVIEW",
            ),
            events,
        )
    }

    @Test
    fun fiveShowUntilThePersonAsksForAll() {
        val projects = (1..8).map { "m$it" to mission("Shop $it").copy(updatedAt = it.toLong()) }
        show(source("studio", project, *projects.toTypedArray()))
        search("shop")
        tag("found-project-m8").assertExists()
        tag("found-project-m3").assertDoesNotExist()
        inList("all-projects").assertTextEquals("Show all 8").performClick()
        tag("all-projects").assertDoesNotExist()
        inList("found-project-m1").assertExists()
        search("shop ")
        tag("found-project-m3").assertDoesNotExist()
        inList("all-projects").assertExists()
    }

    @Test
    fun aFolderHidesProjectsAndThreadsThatHaveNotStarted() {
        show(source("studio", *shop))
        search("shop")
        tap("project-project")
        tag("found-project-shop").assertDoesNotExist()
        tag("found-thread-rules").assertDoesNotExist()
        assertEquals(listOf("session-worker", "session-mine", "session-before"), shown())
    }

    @Test
    fun aComputerThatNamesNoThreadsShowsThemByTheirSessions() {
        show(
            source("studio", *shop.filter { it.second !is EntityData.MissionThread }.toTypedArray())
        )
        search("work")
        compose.onNodeWithText("Threads").assertExists()
        compose.onNodeWithText("Sessions").assertDoesNotExist()
        tag("session-worker").assertContentDescriptionContains("The new shop", substring = true)
    }

    @Test
    fun aComputerThatIsAwayShowsWhatThePhoneKnows() {
        val away = MachineState.Reconnecting(0, "offline")
        show(source("attic", *shop, state = away), source("studio", project))
        search("shop")
        tag("found-project-shop").assert(hasText("attic")).performClick()
        tag("found-thread-rules").assert(hasText("The new shop · attic"))
        tag("session-worker")
            .assertContentDescriptionContains("attic is not connected", substring = true)
        assertEquals(listOf("project attic shop null"), events)
        search("garden")
        compose.onNodeWithText("Nothing has “garden” in it", substring = true).assertIsDisplayed()
    }

    @Test
    @Config(fontScale = 2f)
    fun theGroupsCanBeUsedWithTheLargestText() {
        show(source("studio", *shop), source("attic", project))
        search("shop")
        for (name in
            listOf("found-project-shop", "found-project-old", "found-thread-rules")) inList(name)
            .assertHeightIsAtLeast(56.dp)
        inList("session-worker").assertHeightIsAtLeast(56.dp)
        assertControls()
    }
}
