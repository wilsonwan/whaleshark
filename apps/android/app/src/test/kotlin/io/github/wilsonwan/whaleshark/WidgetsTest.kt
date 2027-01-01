package io.github.wilsonwan.whaleshark

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Looper
import android.view.View
import android.widget.TextView
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedUsage
import java.io.File
import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private fun live(
    machine: String,
    id: String,
    needsYou: Boolean = false,
    state: SessionState = if (needsYou) SessionState.NEEDS_YOU else SessionState.WORKING,
    at: Long = 0,
    pinnedAt: Long? = null,
) =
    WidgetSession(
        NoticeDestination(machine, id),
        "Title $id",
        "notes",
        state,
        if (needsYou) "Needs you: Approval" else "Working",
        if (needsYou) "Wants to run git push" else null,
        pinnedAt,
        at = at,
    )

private fun List<WidgetSession>.ids() = map { it.target.id }

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class WidgetsTest {
    @Test
    fun theWidgetRestoresTheChosenOrderForIdenticalSessionIdsOnDifferentComputers() {
        val first = "54889457-4fbb-4c7c-8667-b82bc5c0dc02"
        val second = "aa106915-4fc5-41a1-94c3-0565ee298b12"
        val saved = listOf("$second/10/shared/id", "$first/30/shared/id")
        val pins = SessionPinOrder(mapOf("desk" to first, "laptop" to second), saved)
        fun rows(machine: String, time: Long) =
            snapshot(
                    "p" to EntityData.Project("Notes", "/notes", null),
                    "shared/id" to
                        session(SessionState.IDLE, at = 1).copy(project = "p", pinnedAt = time),
                )
                .widgetSessions(machine, 50, pins)

        val app = RuntimeEnvironment.getApplication()
        val file = File(app.cacheDir, "widget-pins")
        val sessions = Known(rows("desk", 30) + rows("laptop", 10))
        assertTrue(WidgetStore(file).write(WidgetState(sessions)))
        val restored = WidgetStore(file).read().sessions.items
        val shown = WidgetChoice(setOf(WidgetRows.PINNED)).shown(restored, 50)
        assertEquals(listOf("laptop", "desk"), shown.rows.map { it.target.machine })
        assertEquals(saved, shown.rows.map { it.pinKey })
    }
}

class WidgetDataTest {
    @Test
    fun thePinnedSectionKeepsNewPinsAboveTheChosenOrder() {
        val rows =
            listOf(
                live("a", "later", pinnedAt = 30).copy(pinPosition = 1),
                live("b", "first", pinnedAt = 10).copy(pinPosition = 0),
                live("b", "new", pinnedAt = 40),
            )
        val choice = WidgetChoice(setOf(WidgetRows.PINNED))
        assertEquals(listOf("new", "first", "later"), choice.shown(rows, 50).rows.ids())
    }

    @Test
    fun freshSessionsReplaceTheirConnectionsAndOthersAreKeptUntilRemoved() {
        val known = Known(listOf(live("a", "1"), live("b", "2")), at = 5, live = true)
        val merged =
            mergeSessions(
                known,
                mapOf("a" to listOf(live("a", "3"), live("a", "4", true))),
                setOf("a", "b"),
                9,
            )
        assertEquals(listOf("4", "3", "2"), merged.items.map { it.target.id })
        assertEquals(9, merged.at)
        assertTrue(merged.live)
        val offline = mergeSessions(merged, emptyMap(), setOf("a"), 20)
        assertEquals(listOf("4", "3"), offline.items.map { it.target.id })
        assertEquals(9, offline.at)
        assertFalse(offline.live)
        val many =
            mergeSessions(Known(), mapOf("a" to (1..40).map { live("a", "$it") }), setOf("a"), 1)
        assertEquals(40, many.items.size)
        assertEquals(MOST_WIDGET_ROWS, WidgetChoice().shown(many.items, 1).rows.size)
    }

    @Test
    fun sessionsOfAComputerThatIsAwayAreLastAndAskForNothing() {
        val known = Known(listOf(live("off", "asks", true, at = 9), live("off", "runs", at = 8)))
        val fresh = mapOf("on" to listOf(live("on", "old", at = 1)))
        val merged = mergeSessions(known, fresh, setOf("on", "off"), 10)
        val shown = WidgetChoice().shown(merged.items, 10)
        assertEquals(emptyList<String>(), shown.asking.ids())
        assertEquals(listOf("old", "runs"), shown.rows.ids())
        assertEquals(listOf(false, true), shown.rows.map { it.away })
        val back = mapOf("on" to fresh.getValue("on"), "off" to known.items)
        val again = mergeSessions(merged, back, setOf("on", "off"), 11)
        assertEquals(listOf("asks"), WidgetChoice().shown(again.items, 11).asking.ids())
    }

    @Test
    fun nothingIsStoredAgainWhileTheSessionsStayTheSame() {
        val sessions = listOf(live("a", "1"))
        val fresh = mapOf("a" to sessions)
        val known = mergeSessions(Known(), fresh, setOf("a"), 1000)
        assertSame(known, mergeSessions(known, fresh, setOf("a"), 60_000))
        assertEquals(600_000, mergeSessions(known, fresh, setOf("a"), 600_000).at)
        assertEquals(500, mergeSessions(known, fresh, setOf("a"), 500).at)
        val moved = mapOf("a" to listOf(live("a", "1", true)))
        assertEquals(60_000, mergeSessions(known, moved, setOf("a"), 60_000).at)
    }

    @Test
    fun rowsAreThePinnedAndThenTheRunningSessionsUnlessChosenOtherwise() {
        val day = 24 * 3_600_000L
        val sessions =
            listOf(
                live("a", "asks-late", true, at = 50),
                live("b", "asks-first", true, at = 20),
                live("a", "pinned-old", state = SessionState.DONE, at = 5, pinnedAt = 1),
                live("a", "pinned-runs", at = 30, pinnedAt = 2),
                live("a", "runs", at = 40),
                live("b", "runs-later", at = 60),
                live("a", "finished", state = SessionState.DONE, at = 45),
            )
        val usual = WidgetChoice().shown(sessions, now = 100)
        assertEquals(listOf("asks-first", "asks-late"), usual.asking.ids())
        assertEquals(
            listOf("pinned-runs", "pinned-old", "runs-later", "runs"),
            usual.rows.ids(),
        )
        val all = WidgetChoice(WidgetRows.entries.toSet(), withoutComputers = setOf("b"))
        assertEquals(listOf("asks-late"), all.shown(sessions, 100).asking.ids())
        assertEquals(
            listOf("asks-late", "pinned-runs", "pinned-old", "runs", "finished"),
            all.shown(sessions, 100).rows.ids(),
        )
        assertFalse("finished" in all.shown(sessions, day + 45).rows.ids())
    }

    @Test
    fun idleSessionsOnlyShowWhenPinned() {
        val sessions =
            listOf(
                live("a", "new", state = SessionState.IDLE, at = 100),
                live("a", "pin", state = SessionState.IDLE, at = 100, pinnedAt = 100),
            )
        fun rows(kind: WidgetRows) = WidgetChoice(setOf(kind)).shown(sessions, 100).rows.ids()
        assertTrue(rows(WidgetRows.RUNNING).isEmpty())
        assertTrue(rows(WidgetRows.FINISHED).isEmpty())
        assertEquals(listOf("pin"), rows(WidgetRows.PINNED))
    }

    @Test
    fun onlySessionsAWidgetCanShowAreKept() {
        val now = 100 * 3_600_000L
        val directory =
            snapshot(
                "p" to EntityData.Project("notes", "/notes", null),
                "runs" to session(SessionState.WORKING, at = 1).copy(project = "p"),
                "asks" to
                    session(SessionState.NEEDS_YOU, at = 1)
                        .copy(
                            project = "p",
                            line = SessionLine(SessionLineKind.REQUEST, "Wants to run git push"),
                        ),
                "new" to session(SessionState.IDLE, at = now).copy(project = "p"),
                "old" to session(SessionState.IDLE, at = 1).copy(project = "p"),
                "pinned" to session(SessionState.IDLE, at = 1).copy(project = "p", pinnedAt = 3),
                "recent" to session(SessionState.DONE, at = now - 5).copy(project = "p"),
                "archived" to
                    session(SessionState.WORKING, at = 1).copy(project = "p", archivedAt = 2),
                "manual" to
                    session(SessionState.WORKING, at = 1)
                        .copy(project = "p", snoozedUntil = UNTIL_WOKEN),
                "snoozed" to
                    session(SessionState.WORKING, at = 1)
                        .copy(project = "p", snoozedUntil = now + 1),
            )
        val kept = directory.widgetSessions("m", now).associateBy { it.target.id }
        assertEquals(setOf("runs", "asks", "pinned", "recent"), kept.keys)
        assertEquals("Wants to run git push", kept.getValue("asks").line)
        assertEquals(3L, kept.getValue("pinned").pinnedAt)
        val masked = kept.getValue("asks").masked()
        assertEquals("Session in notes", masked.title)
        assertNull(masked.line)
    }

    @Test
    fun timesSayWhetherTheyAreLiveAndWhenLimitsStartOver() {
        val zone = ZoneId.systemDefault()
        fun at(day: Int, hour: Int) =
            LocalDateTime.of(2026, 12, day, hour, 0).atZone(zone).toInstant().toEpochMilli()
        val time = { ms: Long -> java.time.Instant.ofEpochMilli(ms).atZone(zone).hour.toString() }
        assertEquals("Updated 9", asOf(at(16, 9), true, at(16, 10), time))
        assertEquals("Offline · last known 15 Dec, 9", asOf(at(15, 9), false, at(16, 10), time))
        assertEquals("Resets 14", resetWords(at(16, 14), at(16, 10), time))
        assertEquals("Resets Fri 14", resetWords(at(18, 14), at(16, 10), time))
        assertEquals("Resets 30 Dec 14", resetWords(at(30, 14), at(16, 10), time))
        assertEquals("", resetWords(at(16, 9), at(16, 10), time))
        assertEquals("60%", percent(60.0))
        assertEquals("9.5%", percent(9.5))
        assertEquals("12.3%", percent(12.34))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class WidgetViewsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private fun text(view: View, id: Int) = view.findViewById<TextView>(id).text.toString()

    @Test
    fun anUnreadComputerDoesNotHideTheLastReadingTime() {
        val at = ScriptedUsage.CLOCK_START
        val first = mergeSessions(Known(), mapOf("a" to emptyList()), setOf("a"), at)
        val ids = setOf("a", "b", "c")
        val now = at + 3600000
        val later = mergeSessions(first, mapOf("c" to emptyList()), ids, now)
        val offline = mergeSessions(later, emptyMap(), ids, now + 1000)
        val drawing = WidgetDrawing(app, now)
        val choice = WidgetChoice(withoutComputers = setOf("c"))
        val view = drawing.sessions(1, offline, choice).apply(app, null)
        assertEquals(asOf(at, false, now, drawing::stamp), text(view, R.id.widget_when))
    }

    @Test
    fun anOfflineQuestionSurvivesABusyComputer() {
        val ids = setOf("a", "b")
        val first =
            mergeSessions(
                Known(),
                mapOf("a" to listOf(live("a", "ask", true).copy(line = "x".repeat(6000)))),
                ids,
                1,
            )
        val store = WidgetStore(File(app.noBackupFilesDir, "widgets"))
        val onlyA = WidgetChoice(setOf(WidgetRows.NEEDS_YOU), withoutComputers = setOf("b"))
        for (choice in listOf(onlyA, onlyA.copy(withoutComputers = emptySet()), WidgetChoice())) {
            val size = if (WidgetRows.RUNNING in choice.rows) 13500 else 5000
            val rows = (1..60).map { live("b", "run-$it").copy(line = "x".repeat(size)) }
            val merged = mergeSessions(first, mapOf("b" to rows), ids, 2)
            assertTrue(store.write(WidgetState(merged), listOf(choice)))
            val saved = store.read().sessions
            assertTrue(saved.items.any { it.target.machine == "a" && it.away })
            val drawing = WidgetDrawing(app, 3)
            if (choice.withoutComputers.isEmpty()) {
                val mixed = drawing.sessions(1, saved, choice).apply(app, null)
                assertEquals(app.getString(R.string.app_name), text(mixed, R.id.widget_title))
            }
            val offline = if (choice == onlyA) saved else mergeSessions(saved, emptyMap(), ids, 3)
            val view = drawing.sessions(1, offline, choice).apply(app, null)
            assertEquals("1 needs you", text(view, R.id.widget_title))
        }
    }

    @Test
    fun aWidgetWithNoComputersSelectedDoesNotAskToLoad() {
        val ids = setOf("a", "b")
        val known = mergeSessions(Known(), ids.associateWith { emptyList() }, ids, 1)
        val choice = WidgetChoice(withoutComputers = ids)
        val view = WidgetDrawing(app, 1).sessions(1, known, choice).apply(app, null)
        assertEquals("No computers selected", text(view, R.id.widget_when))
    }

    @Test
    fun onlyTheSelectedComputerDatesTheSessionsWidget() {
        val ids = setOf("a", "b")
        val at = ScriptedUsage.CLOCK_START
        val first =
            mergeSessions(
                Known(),
                mapOf("a" to listOf(live("a", "ask", true)), "b" to emptyList()),
                ids,
                at,
            )
        val now = at + 3600000
        val merged = mergeSessions(first, mapOf("b" to listOf(live("b", "run"))), ids, now)
        val store = WidgetStore(File(app.noBackupFilesDir, "widgets"))
        assertTrue(store.write(WidgetState(merged)))
        val drawing = WidgetDrawing(app, now)
        val choice = WidgetChoice(setOf(WidgetRows.NEEDS_YOU), withoutComputers = setOf("b"))
        val view = drawing.sessions(1, store.read().sessions, choice).apply(app, null)
        assertEquals(asOf(at, false, now, drawing::stamp), text(view, R.id.widget_when))
        assertEquals("1 needs you", text(view, R.id.widget_title))
        assertEquals("", text(view, R.id.widget_empty))
        val online =
            drawing
                .sessions(2, store.read().sessions, WidgetChoice(withoutComputers = setOf("a")))
                .apply(app, null)
        assertEquals(asOf(now, true, now, drawing::stamp), text(online, R.id.widget_when))
    }

    @Test
    fun aComputerWithNoSessionsStillHasItsOwnReadingTime() {
        val ids = setOf("a", "b")
        val at = ScriptedUsage.CLOCK_START
        val first = mergeSessions(Known(), ids.associateWith { emptyList() }, ids, at)
        val now = at + 60000
        val merged = mergeSessions(first, mapOf("b" to emptyList()), ids, now)
        val drawing = WidgetDrawing(app, now)
        val view =
            drawing
                .sessions(1, merged, WidgetChoice(withoutComputers = setOf("b")))
                .apply(app, null)
        assertEquals(asOf(at, false, now, drawing::stamp), text(view, R.id.widget_when))
        assertEquals("", text(view, R.id.widget_empty))
    }

    @Test
    fun aFailedFeedUpdateNeitherDrawsNorPublishesUnsavedData() = runTest {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        val widgets = Widgets(app, hides = { false })
        val before = WidgetState(Known(listOf(live("a", "1")), 7, true))
        widgets.write(before)
        assertTrue(File(app.noBackupFilesDir, "widgets.new").mkdir())
        val feed = WidgetFeed(widgets, backgroundScope)
        feed.follow(MutableStateFlow(null))
        val published = feed.state.first { it != null }
        assertTrue(text(manager.getViewFor(id), R.id.widget_when).startsWith("Updated "))
        assertEquals(before, published)
    }

    @Test
    fun aFailedWriteKeepsThePreviousSnapshotAndAllowsTheNextUpdate() {
        val store = WidgetStore(File(app.cacheDir, "snapshot"))
        val before = WidgetState(Known(listOf(live("a", "1"))))
        store.write(before)
        val blocked = File(app.cacheDir, "snapshot.new")
        assertTrue(blocked.mkdir())
        assertFalse(store.write(WidgetState()))
        assertEquals(before, store.read())
        assertTrue(blocked.delete())
        store.write(WidgetState())
        assertEquals(WidgetState(), store.read())
    }

    @Test
    fun aFailedRenameDoesNotCountAsASave() {
        val target = File(app.cacheDir, "directory")
        assertTrue(target.mkdir())
        assertFalse(WidgetStore(target).write(WidgetState()))
        assertFalse(File(app.cacheDir, "directory.new").exists())
    }

    @Test
    fun failedChoiceWritesKeepThePreviousChoices() {
        val choices = WidgetChoiceStore(File(app.cacheDir, "choices"))
        choices.save(1, WidgetChoice())
        assertTrue(File(app.cacheDir, "choices.new").mkdir())
        choices.forget(setOf(1))
        assertEquals(mapOf(1 to WidgetChoice()), choices.read())
    }

    @Test
    fun widgetRowsMaskKeysInStorageAndOnScreen() {
        val key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"
        val directory =
            snapshot(
                "p" to EntityData.Project("Notes $key", "/notes", null),
                "s" to
                    session(SessionState.WORKING, at = 1)
                        .copy(
                            project = "p",
                            title = "Use $key here",
                            line = SessionLine(SessionLineKind.STEP, "Checking $key"),
                        ),
            )
        val item = directory.widgetSessions("m", 2).single()
        val file = File(app.noBackupFilesDir, "widgets")
        WidgetStore(file).write(WidgetState(Known(listOf(item))))
        assertFalse(key in file.readText())
        val rendered = item.row(WidgetDrawing(app, 0)).apply(app, null)
        assertEquals(hideKeys("Use $key here"), text(rendered, R.id.widget_name))
        assertEquals(hideKeys("Checking $key"), text(rendered, R.id.widget_detail))
        assertEquals(hideKeys("Notes $key"), item.project)

        file.writeText(file.readText().replace(hideKeys(key), key))
        assertEquals(item, WidgetStore(file).read().sessions.items.single())
        assertFalse(key in file.readText())
    }

    @Test
    fun theStoreKeepsWhatWasShownAndIgnoresADamagedFile() {
        val file = File(app.cacheDir, "widgets-store")
        val store = WidgetStore(file)
        assertEquals(WidgetState(), store.read())
        val state =
            WidgetState(
                Known(
                    listOf(live("a", "1", true, pinnedAt = 4), live("a", "2").copy(away = true)),
                    7,
                    true,
                ),
                Known(
                    listOf(
                        WidgetLimit("codex", "Codex · 5h", 12.5, 99),
                        WidgetLimit("pi", "Pi", null, null),
                    ),
                    8,
                    false,
                ),
            )
        store.write(state)
        assertEquals(state, store.read())
        file.writeText("{not json")
        assertEquals(WidgetState(), store.read())
        file.writeText("x".repeat(300 * 1024))
        assertEquals(WidgetState(), store.read())
    }

    @Test
    fun pinnedSessionsCannotCrowdOutRunningSessionsInTheStore() {
        val pinned = (1..60).map { live("a", "pin-$it", state = SessionState.DONE, pinnedAt = 1) }
        val fresh = mapOf("a" to pinned + live("a", "local"), "b" to listOf(live("b", "other")))
        val merged = mergeSessions(Known(), fresh, fresh.keys, 1)
        val store = WidgetStore(File(app.cacheDir, "widgets-store"))
        store.write(WidgetState(merged))
        val sessions = store.read().sessions.items
        val laptop = WidgetChoice(withoutComputers = setOf("a"))
        assertEquals(listOf("other"), laptop.shown(sessions, 1).rows.ids())
        val running = WidgetChoice(setOf(WidgetRows.RUNNING), withoutComputers = setOf("b"))
        assertEquals(listOf("local"), running.shown(sessions, 1).rows.ids())
    }

    @Test
    fun extraLimitsCannotMakeTheWidgetFileTooLargeToRead() {
        val limits =
            (1..640).map { WidgetLimit("codex", "界".repeat(150), 40.0, null, machine = "m$it") }
        val store = WidgetStore(File(app.cacheDir, "widgets-store"))
        assertTrue(store.write(WidgetState(limits = limits.knownLimits())))
        val saved = store.read().limits.items
        assertTrue(saved.size > MOST_WIDGET_ROWS)
        assertEquals(limits.take(saved.size), saved)
    }

    @Test
    fun extraCandidatesCannotMakeTheWidgetFileTooLargeToRead() {
        val fresh =
            (1..MAX_MACHINES).associate { machine ->
                val id = machine.toString()
                id to (1..MOST_WIDGET_ROWS).map { live(id, "run-$it").copy(line = "x".repeat(300)) }
            }
        val merged = mergeSessions(Known(), fresh, fresh.keys, 1)
        val store = WidgetStore(File(app.cacheDir, "widgets-store"))
        val last = WidgetChoice(withoutComputers = fresh.keys - MAX_MACHINES.toString())
        store.write(WidgetState(merged), listOf(last))
        val saved = store.read().sessions.items
        assertEquals(MOST_WIDGET_ROWS, WidgetChoice().shown(saved, 1).rows.size)
        assertEquals(MOST_WIDGET_ROWS, last.shown(saved, 1).rows.size)
    }

    @Test
    fun choicesAreKeptForEachWidgetUntilItIsRemoved() {
        val file = File(app.cacheDir, "widget-choices")
        val store = WidgetChoiceStore(file)
        assertEquals(emptyMap<Int, WidgetChoice>(), store.read())
        val mine =
            WidgetChoice(setOf(WidgetRows.FINISHED), setOf("laptop"), withoutAgents = setOf("pi"))
        store.save(1, mine)
        store.save(2, WidgetChoice(rows = emptySet()))
        assertEquals(mapOf(1 to mine, 2 to WidgetChoice(emptySet())), store.read())
        store.forget(setOf(1))
        assertEquals(setOf(2), store.read().keys)
        file.writeText("{\"1\":7}")
        assertEquals(emptyMap<Int, WidgetChoice>(), store.read())
    }

    private fun sessionsWidget(hides: Boolean = false, vararg sessions: WidgetSession): View {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        Widgets(app, hides = { hides })
            .write(WidgetState(Known(sessions.toList(), System.currentTimeMillis(), false)))
        return manager.getViewFor(id)
    }

    private fun View.tapped(): Intent {
        assertTrue(performClick())
        return shadowOf(app).nextStartedActivity
    }

    @Test
    fun enablingAppLockMasksTheWidgetBeforeTheSettingIsWritten() = runTest {
        val widgets = Widgets(app)
        val state = WidgetState(Known(listOf(live("a", "1", true)), 7, true))
        assertEquals("Title 1", widgets.shownSessions(state).items.single().title)
        val redraw =
            launch(Dispatchers.Unconfined) {
                app.lock.settings.first { it?.enabled == true }
                assertFalse(storedLock(app).enabled)
                val shown = widgets.shownSessions(state).items.single()
                assertEquals("Session in notes", shown.title)
                assertNull(shown.line)
            }
        app.lock.turn(true)
        redraw.join()
    }

    @Test
    fun theNumberAtTheTopOpensTheSessionThatWaitsLongest() {
        val view =
            sessionsWidget(
                false,
                live("a", "1"),
                live("a", "2", true, at = 9),
                live("b", "3", true, at = 4),
            )
        assertEquals("2 need you", text(view, R.id.widget_title))
        val header = view.findViewById<View>(R.id.widget_header)
        assertEquals(
            "2 sessions need you. Open the next one",
            header.contentDescription.toString(),
        )
        assertTrue(text(view, R.id.widget_when).startsWith("Offline · last known "))
        assertEquals(NoticeDestination("b", "3"), header.tapped().opening()?.target)
    }

    @Test
    fun withoutAQuestionTheTopNamesTheAppAndOpensIt() {
        val view = sessionsWidget(false, live("a", "1"))
        assertEquals(app.getString(R.string.app_name), text(view, R.id.widget_title))
        val opening = view.findViewById<View>(R.id.widget_header).tapped().opening()
        assertNotNull(opening)
        assertNull(opening?.target)
    }

    @Test
    fun turningOffDictationHidesOnlyTheSpeechAction() {
        app.phone.dictationEnabled(false)
        val view = sessionsWidget()
        assertEquals(View.GONE, view.findViewById<View>(R.id.widget_talk).visibility)
        assertEquals(NEW_SESSION, view.findViewById<View>(R.id.widget_new).tapped().action)
        app.phone.dictationEnabled(true)
        assertEquals(View.VISIBLE, sessionsWidget().findViewById<View>(R.id.widget_talk).visibility)
    }

    @Test
    fun theWidgetStartsASessionByTextOrByVoice() {
        val view = sessionsWidget()
        assertEquals("Nothing running", text(view, R.id.widget_empty))
        assertEquals(NEW_SESSION, view.findViewById<View>(R.id.widget_new).tapped().action)
        assertEquals(SPEAK_SESSION, view.findViewById<View>(R.id.widget_talk).tapped().action)
    }

    @Test
    fun aWidgetIsDrawnFromTheFileBeforeTheAppConnects() {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        assertEquals("Open Whaleshark to load this", text(manager.getViewFor(id), R.id.widget_when))
        val file = File(app.noBackupFilesDir, "widgets")
        WidgetStore(file).write(WidgetState(Known(listOf(live("a", "1", true)), 7, false)))
        Widgets(app, hides = { false }).render()
        assertEquals("1 needs you", text(manager.getViewFor(id), R.id.widget_title))
    }

    @Test
    fun theLimitsWidgetTitlesItself() {
        val limits = Known(listOf(WidgetLimit("pi", "Pi · 5h", 40.0, null)), 1, true)
        val view = WidgetDrawing(app, 5).all(limits).apply(app, null)
        assertEquals("Usage limits", text(view, R.id.widget_title))
        assertTrue(text(view, R.id.widget_when).startsWith("Updated "))
    }

    @Test
    fun aLegacyBalanceDoesNotShowThePhoneTime() {
        val legacy = Known(listOf(WidgetLimit("pi", "Pi", 40.0, null)), 1, true).stale()
        val drawing = WidgetDrawing(app, 5)
        assertEquals("Last known", text(drawing.all(legacy).apply(app, null), R.id.widget_when))
        assertEquals(
            "40% left",
            text(drawing.tightest(legacy).apply(app, null), R.id.widget_percent),
        )
    }

    @Test
    fun excludingEveryBalanceLeavesNoReading() {
        val limits = Known(listOf(WidgetLimit("pi", "Pi", 40.0, null)), 1, true)
        val choice = WidgetChoice(withoutAgents = setOf("pi"))
        val view = WidgetDrawing(app, 5).limits(limits, choice).apply(app, null)
        assertEquals("Unavailable", text(view, R.id.widget_percent))
    }

    @Test
    fun limitsWithoutAReadingAreUnavailable() {
        val drawing = WidgetDrawing(app, 5)
        assertEquals("Unavailable", text(drawing.all(Known()).apply(app, null), R.id.widget_when))
        assertEquals(
            "Unavailable",
            text(drawing.tightest(Known()).apply(app, null), R.id.widget_percent),
        )
    }

    @Test
    fun anOpenChoiceIsNamedAndLeadsToUsage() {
        val open = Known<WidgetLimit>(open = setOf("codex"))
        val drawing = WidgetDrawing(app, 5)
        val full = drawing.all(open).apply(app, null)
        assertEquals("Choose in Usage which agents to read", text(full, R.id.widget_empty))
        assertEquals("", text(full, R.id.widget_when))
        for (part in listOf(R.id.widget_header, R.id.widget_empty)) assertTrue(
            checkNotNull(full.findViewById<View>(part).tapped().opening()).limits
        )
        val small = drawing.tightest(open).apply(app, null)
        assertEquals("Choose in Usage", text(small, R.id.widget_percent))
        val background = small.findViewById<View>(android.R.id.background)
        assertTrue(checkNotNull(background.tapped().opening()).limits)

        val left = WidgetChoice(withoutAgents = setOf("codex"))
        val without = drawing.limits(open, left).apply(app, null)
        assertEquals("Unavailable", text(without, R.id.widget_percent))
        val limits = open.copy(items = listOf(WidgetLimit("pi", "Pi", 40.0, null)))
        val shown = drawing.tightest(limits).apply(app, null)
        assertEquals("40% left", text(shown, R.id.widget_percent))
    }

    @Test
    fun theFileKeepsWhichChoicesAreOpen() {
        val store = WidgetStore(File(app.noBackupFilesDir, "widgets-open"))
        val state = WidgetState(limits = Known(open = setOf("codex", "pi")))
        assertTrue(store.write(state))
        assertEquals(state, store.read())
        assertEquals(setOf("codex", "pi"), store.read().limits.stale().open)
    }

    @Test
    fun aSmallUsageWidgetShowsTheLimitWithTheLeastLeft() {
        fun small(vararg limits: WidgetLimit) =
            WidgetDrawing(app, 5).tightest(Known(limits.toList(), 1, true)).apply(app, null)
        val view =
            small(
                WidgetLimit("pi", "Pi", null, null),
                WidgetLimit("claudecode", "Claude Code · Weekly", 60.0, null),
                WidgetLimit("claudecode", "Claude Code · 5h", 42.0, null),
            )
        assertEquals("42% left", text(view, R.id.widget_percent))
        assertEquals("Claude Code · 5h", text(view, R.id.widget_name))
        assertEquals("Unavailable", text(small(), R.id.widget_percent))
        assertEquals(
            "Not reported",
            text(small(WidgetLimit("pi", "Pi", null, null)), R.id.widget_percent),
        )
    }
}

class WidgetFeedTest : ShellFixture() {
    private val store
        get() = WidgetStore(File(app.noBackupFilesDir, "widgets"))

    private fun assertStale(before: Known<WidgetLimit>, after: Known<WidgetLimit>) {
        assertFalse(after.live)
        assertEquals(before.at, after.at)
        assertEquals(before.items.map { it.copy(current = false) }, after.items)
    }

    private fun FakeMachine.balance(agent: String, state: String, at: Long, used: Double = 40.0) {
        val entry =
            usage.agentLimits(agent, "plus", usage.window("five", "5h", 18_000_000, used, null))
        usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    JsonObject(
                        entry +
                            mapOf("state" to JsonPrimitive(state), "readAt" to JsonPrimitive(at))
                    )
                )
            }
        }
    }

    private fun TestScope.awaitLimits(ready: (Known<WidgetLimit>) -> Boolean) =
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            ready(store.read().limits)
        }

    private suspend fun TestScope.twoBalances(): Pair<FakeMachine, FakeMachine> {
        shadowOf(AppWidgetManager.getInstance(app))
            .createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val pair = twoConnected()
        awaitLimits { it.items.size == 2 && it.live }
        return pair
    }

    private suspend fun TestScope.twoConnected(): Pair<FakeMachine, FakeMachine> {
        val first =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        first.balance("codex", "ok", ScriptedUsage.CLOCK_START)
        openList(first)
        val machine = app.shell.machines.value!!.single()
        val second = FakeMachine(backgroundScope, emptyList())
        second.balance("claudecode", "ok", ScriptedUsage.CLOCK_START - 3_600_000)
        second.connect()
        supply(second)
        val sessions = app.sessions!!(machine.connection!!, MutableStateFlow(null))
        app.shell.machines.value =
            listOf(
                machine,
                machine.copy(entry = machine.entry.copy(id = "two"), sessions = sessions),
            )
        return first to second
    }

    private fun FakeMachine.failBalance(agent: String) {
        val entry = usage.agentLimits(agent, "plus")
        usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    JsonObject(
                        entry +
                            mapOf(
                                "state" to JsonPrimitive("failed"),
                                "limits" to JsonNull,
                                "readAt" to JsonNull,
                            )
                    )
                )
            }
        }
    }

    @Test
    fun theNewestStaleReadingKeepsAllItsWindows() = runTest {
        val (first, second) = twoBalances()
        first.balance("codex", "ok", ScriptedUsage.CLOCK_START - 1000)
        second.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    second.usage.agentLimits(
                        "codex",
                        "plus",
                        second.usage.window("five", "5h", 18_000_000, 40.0, null),
                        second.usage.window("week", "Weekly", 604_800_000, 10.0, null),
                    )
                )
            }
        }
        app.widgets.wanted()
        awaitLimits { it.items.size == 2 && it.items.all { row -> row.machine == "two" } }
        val before = store.read().limits
        first.balance("codex", "failed", ScriptedUsage.CLOCK_START - 1000)
        second.failBalance("codex")
        app.widgets.wanted()
        awaitLimits { !it.live }
        assertStale(before, store.read().limits)
        first.balance("codex", "failed", ScriptedUsage.CLOCK_START + 1000)
        app.widgets.wanted()
        awaitLimits { it.at == ScriptedUsage.CLOCK_START + 1000 }
        assertEquals("m", store.read().limits.items.single().machine)
    }

    @Test
    fun aFreshReadingReplacesTheSameAccountOnAnotherComputer() = runTest {
        val (_, second) = twoBalances()
        second.balance("codex", "ok", ScriptedUsage.CLOCK_START + 1000)
        app.widgets.wanted()
        awaitLimits { it.items.singleOrNull()?.machine == "two" }
        second.failBalance("codex")
        app.widgets.wanted()
        awaitLimits { it.items.any { row -> row.machine == "m" } }
        val limits = store.read().limits
        assertEquals(listOf("m"), limits.items.map { it.machine })
        assertTrue(limits.live)
        assertEquals(ScriptedUsage.CLOCK_START, limits.at)
    }

    @Test
    fun aProviderWithoutCachedLimitsKeepsItsBalance() = runTest {
        val (_, second) = twoBalances()
        val before = store.read().limits
        second.failBalance("claudecode")
        app.widgets.wanted()
        awaitLimits { it != before }
        val after = store.read().limits
        assertFalse(after.live)
        assertEquals(before.at, after.at)
        assertEquals(
            before.items.map { it.copy(current = it.agent == "codex") }.toSet(),
            after.items.toSet(),
        )
    }

    private fun FakeMachine.unread(vararg choices: Pair<String, String>) {
        usage.limits = buildJsonObject {
            putJsonArray("agents") {
                for ((agent, choice) in choices) {
                    add(
                        usage.agentLimits(agent, null).changed {
                            put("state", "missing")
                            put("limits", JsonNull)
                            put("readAt", JsonNull)
                            put("choice", choice)
                        }
                    )
                }
            }
        }
    }

    @Test
    fun aRefusedAgentLeavesTheWidgetAndAnOpenOneIsAskedFor() = runTest {
        shadowOf(AppWidgetManager.getInstance(app))
            .createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.settings("usageSources" to buildJsonObject {}),
                ),
            )
        fake.features += USAGE_CHOICE
        fake.usage.outside = listOf(fake.usage.outside("claudecode", "Claude Code"))
        openList(fake)
        awaitLimits { it.items.isNotEmpty() }
        fake.unread("claudecode" to "open")
        app.widgets.wanted()
        awaitLimits { it.items.isEmpty() }
        assertEquals(Known<WidgetLimit>(open = setOf("claudecode")), store.read().limits)

        fake.unread("claudecode" to "no")
        fake.change(
            FakeMachine.settings("usageSources" to buildJsonObject { put("claudecode", false) })
        )
        awaitLimits { it.open.isEmpty() }
        assertEquals(Known<WidgetLimit>(), store.read().limits)
    }

    @Test
    fun anAgentThatUsageDoesNotAskAboutIsNotOpen() = runTest {
        shadowOf(AppWidgetManager.getInstance(app))
            .createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val refused = buildJsonObject { put("claudecode", false) }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.settings("usageSources" to refused),
                ),
            )
        fake.features += USAGE_CHOICE
        val claude = fake.usage.outside("claudecode", "Claude Code")
        val folder = fake.usage.outside("copilot", "Copilot", limits = false)
        fake.usage.outside = listOf(claude, folder)
        openList(fake)
        awaitLimits { it.items.isNotEmpty() }
        fake.unread("claudecode" to "no", "codex" to "open", "copilot" to "open")
        app.widgets.wanted()
        awaitLimits { it.items.isEmpty() }
        assertEquals(Known<WidgetLimit>(), store.read().limits)

        fake.usage.outside = listOf(claude, folder, fake.usage.outside("codex", "Codex"))
        app.widgets.wanted()
        awaitLimits { it.open.isNotEmpty() }
        assertEquals(setOf("codex"), store.read().limits.open)
    }

    @Test
    fun anEmptyAnswerClearsTheReading() = runTest {
        shadowOf(AppWidgetManager.getInstance(app))
            .createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val fake = openList()
        awaitLimits { it.items.isNotEmpty() }
        fake.usage.limits = buildJsonObject { putJsonArray("agents") {} }
        app.widgets.wanted()
        awaitLimits { it.items.isEmpty() }
        assertEquals(Known<WidgetLimit>(), store.read().limits)
    }

    @Test
    fun forgettingTheLastComputerClearsLegacyBalances() = runTest {
        val fake = openList()
        awaitLimits { store.read().sessions.live }
        fake.drop()
        awaitLimits { !store.read().sessions.live }
        val legacy = Known(listOf(WidgetLimit("pi", "Pi", 40.0, null)), 1, false)
        assertTrue(store.write(store.read().copy(limits = legacy)))
        app.shell.machines.value = emptyList()
        awaitLimits {
            store.read().sessions.items.isEmpty() && app.widgets.state.value?.limits == it
        }
        assertEquals(Known<WidgetLimit>(), store.read().limits)
    }

    @Test
    fun anOlderComputerDoesNotBlockBalances() = runTest {
        val (_, second) = twoBalances()
        val before = store.read().limits
        second.usage.supported = false
        app.widgets.wanted()
        awaitLimits { it != before }
        val limits = store.read().limits
        assertEquals(listOf("codex"), limits.items.map { it.agent })
        assertTrue(limits.live)
        assertEquals(ScriptedUsage.CLOCK_START, limits.at)
    }

    @Test
    fun aDisconnectedComputerKeepsBalancesUntilForgotten() = runTest {
        val (first, second) = twoBalances()
        val before = store.read().limits
        first.balance("codex", "ok", ScriptedUsage.CLOCK_START + 1000)
        second.drop()
        awaitLimits { it.items.any { row -> row.readAt == ScriptedUsage.CLOCK_START + 1000 } }
        val now = ScriptedUsage.CLOCK_START + 900000
        first.balance("codex", "ok", now, 75.0)
        val calls = first.params("usage.limits").size
        awaitLimits { limits ->
            if (first.params("usage.limits").size == calls)
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(15))
            limits.items.any { it.readAt == now }
        }
        val limits = store.read().limits
        val drawing = WidgetDrawing(app, now)
        val view =
            drawing
                .limits(limits, WidgetChoice(withoutAgents = setOf("claudecode")))
                .apply(app, null)
        assertEquals("25% left", view.findViewById<TextView>(R.id.widget_percent).text.toString())
        assertEquals(
            drawing.stamp(now),
            view.findViewById<TextView>(R.id.widget_when).text.toString(),
        )
        assertEquals(
            before.items.single { it.machine == "two" }.copy(current = false),
            limits.items.single { it.machine == "two" },
        )
        first.balance("codex", "ok", now + 1000)
        app.shell.machines.value = app.shell.machines.value!!.take(1)
        awaitLimits { it.live && it.items.size == 1 && it.at == now + 1000 }
        assertEquals("codex", store.read().limits.items.single().agent)
    }

    @Test
    fun aFullUsageWidgetKeepsAnOfflineBalanceForOtherWidgets() = runTest {
        val (first, second) = twoBalances()
        val saved = store.read().limits.items.single { it.machine == "two" }
        val windows =
            (1..10)
                .map { first.usage.window("win-$it", "$it h", it * 3600000L, 75.0, null) }
                .toTypedArray()
        first.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(first.usage.agentLimits("codex", "plus", *windows))
                add(first.usage.agentLimits("grok", "plus", *windows))
            }
        }
        second.drop()
        awaitLimits { it.items.size >= MOST_WIDGET_ROWS }
        val limits = store.read().limits
        val choice = WidgetChoice(withoutAgents = setOf("codex", "grok"))
        val view =
            WidgetDrawing(app, ScriptedUsage.CLOCK_START).limits(limits, choice).apply(app, null)
        assertEquals("60% left", view.findViewById<TextView>(R.id.widget_percent).text.toString())
        assertEquals("Stale", view.findViewById<TextView>(R.id.widget_when).text.toString())
        assertEquals(saved.copy(current = false), limits.items.single { it.machine == "two" })
        assertEquals(MOST_WIDGET_ROWS, limits.filterLimits { true }.items.size)
    }

    @Test
    fun aPartialFirstReadShowsTheAvailableBalance() = runTest {
        val (first, second) = twoConnected()
        awaitLimits { store.read().sessions.live }
        assertTrue(first.params("usage.limits").isEmpty())
        second.sends("usage.limits") { ReplyError("failed", "Try later") }
        shadowOf(AppWidgetManager.getInstance(app))
            .createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        awaitLimits { it.items.isNotEmpty() || second.params("usage.limits").size > 1 }
        val limits = store.read().limits
        assertEquals(listOf("codex"), limits.items.map { it.agent })
        assertEquals(ScriptedUsage.CLOCK_START, limits.at)
        assertTrue(limits.live)
        assertTrue(limits.items.single().current)
    }

    @Test
    fun aFailedComputerKeepsBothBalances() = runTest {
        val (_, second) = twoBalances()
        val before = store.read().limits
        second.failNext("usage.limits", "failed", "Try later")
        app.widgets.wanted()
        awaitLimits { it != before }
        assertEquals(
            before.items.map { it.copy(current = it.machine == "m") }.toSet(),
            store.read().limits.items.toSet(),
        )
    }

    @Test
    fun anExcludedBalanceDoesNotDateTheWidget() = runTest {
        val (_, second) = twoBalances()
        second.balance("claudecode", "failed", ScriptedUsage.CLOCK_START - 3_600_000)
        app.widgets.wanted()
        awaitLimits { !it.live }
        val drawing = WidgetDrawing(app, ScriptedUsage.CLOCK_START)
        val choice = WidgetChoice(withoutAgents = setOf("claudecode"))
        val view = drawing.limits(store.read().limits, choice).apply(app, null)
        assertEquals(
            drawing.stamp(ScriptedUsage.CLOCK_START),
            view.findViewById<TextView>(R.id.widget_when).text.toString(),
        )
    }

    @Test
    fun failedAndUnfinishedReadsKeepTheLastBalanceTime() = runTest {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        manager.createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fun answer(state: String) = fake.balance("codex", state, ScriptedUsage.CLOCK_START)
        answer("ok")
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        awaitLimits { it.live }
        val first = store.read().limits
        val asked = fake.params("usage.limits").size
        answer("failed")
        app.widgets.wanted()
        awaitLimits { fake.params("usage.limits").size > asked && it != first }
        val failed = store.read().limits
        val drawing = WidgetDrawing(app, first.at)
        val small = drawing.tightest(failed).apply(app, null)
        val large = drawing.all(failed).apply(app, null)
        assertEquals(ScriptedUsage.CLOCK_START, first.at)
        assertStale(first, failed)
        assertEquals("Stale", small.findViewById<TextView>(R.id.widget_when).text.toString())
        assertEquals(
            "Last known ${drawing.stamp(first.at)}",
            large.findViewById<TextView>(R.id.widget_when).text.toString(),
        )
        val count = fake.params("usage.limits").size
        answer("waiting")
        app.widgets.wanted()
        awaitLimits { fake.params("usage.limits").size > count }
        answer("ok")
        awaitLimits { it.live }
        assertEquals(first, store.read().limits)
    }

    @Test
    fun aWidgetPlacedAfterTheAppWasOpenShowsWhatItLastKnew() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        fun awaitStore(ready: (WidgetState) -> Boolean) =
            compose.waitUntil(10000) {
                testScheduler.runCurrent()
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
                ready(store.read())
            }
        awaitStore { it.sessions.live }
        fake.drop()
        awaitStore { !it.sessions.live }
        assertTrue(store.read().sessions.at > 0)
        assertTrue(fake.params("usage.limits").isEmpty())
    }

    @Test
    fun changingComputersRestoresRowsThatDidNotFitInTheWidgetFile() = runTest {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        val running =
            (1..MOST_WIDGET_ROWS).map {
                val base = FakeMachine.session("s$it")
                val data = base.getValue("data").jsonObject.toMutableMap()
                data["state"] = JsonPrimitive("working")
                data["title"] = JsonPrimitive("山".repeat(100))
                JsonObject(base + ("data" to JsonObject(data)))
            }
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()) + running)
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        val machine = app.shell.machines.value!!.single()
        val machines = List(MAX_MACHINES) { machine.copy(entry = machine.entry.copy(id = "m$it")) }
        app.shell.machines.value = machines
        val last = WidgetChoice(withoutComputers = machines.dropLast(1).map { it.entry.id }.toSet())
        val main = shadowOf(Looper.getMainLooper())
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            main.idleFor(Duration.ofSeconds(1))
            app.widgets.state.value?.sessions?.items?.size == MAX_MACHINES * MOST_WIDGET_ROWS
        }
        fun saved() = last.shown(store.read().sessions.items, 1).rows.size
        assertEquals(0, saved())
        app.widgets.choose(id, last)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            main.idleFor(Duration.ofSeconds(1))
            saved() == MOST_WIDGET_ROWS
        }
    }

    @Test
    fun runningSessionsReachTheWidgetWhileOtherSessionsKeepChanging() = runTest {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        val base = FakeMachine.session("s1")
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), base, FakeMachine.session("s2")),
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        val main = shadowOf(Looper.getMainLooper())
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            main.idleFor(Duration.ofSeconds(1))
            store.read().sessions.live
        }
        val data = base.getValue("data").jsonObject + ("state" to JsonPrimitive("working"))
        fake.change(JsonObject(base + ("data" to JsonObject(data))))
        repeat(60) {
            fake.archive("s2", it % 2 == 0)
            testScheduler.runCurrent()
            main.idleFor(Duration.ofMillis(500))
        }
        assertEquals(listOf("s1"), store.read().sessions.items.ids())
    }

    @Test
    fun runningSessionsAndLimitsReachThePlacedWidgets() = runTest {
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        manager.createWidget(SessionsWidget::class.java, R.layout.widget_sessions)
        manager.createWidget(LimitsWidget::class.java, R.layout.widget_limits)
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1"), FakeMachine.session("s2")),
            )
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits(
                        "claudecode",
                        "max",
                        fake.usage.window("five", "5h", 18_000_000, 40.0, null),
                    )
                )
            }
        }
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("session-s1")
        val base = FakeMachine.session("s1")
        val data = base.getValue("data").jsonObject + mapOf("state" to JsonPrimitive("working"))
        fake.change(JsonObject(base + ("data" to JsonObject(data))))
        app.widgets.wanted()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            store.read().let { it.sessions.live && it.limits.items.isNotEmpty() }
        }
        val state = store.read()
        assertEquals(listOf(NoticeDestination("m", "s1")), state.sessions.items.map { it.target })
        assertEquals(
            listOf(
                WidgetLimit(
                    "claudecode",
                    "Claude Code · 5h",
                    60.0,
                    null,
                    ScriptedUsage.CLOCK_START,
                    true,
                    "m",
                    "a".repeat(64),
                )
            ),
            state.limits.items,
        )
        fake.failNext("usage.limits", "failed", "Try later")
        app.widgets.wanted()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            !store.read().limits.live
        }
        assertStale(state.limits, store.read().limits)
    }
}
