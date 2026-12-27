package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import java.time.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class RowActionsTest {
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private val actions
        get() = machine.rowActions

    private val directory
        get() = fake.directory.snapshot.value

    private suspend fun TestScope.start(
        sameConnection: Boolean = false,
        writer: Boolean = false,
        features: List<String> = emptyList(),
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), FakeMachine.session("b")),
            )
        fake.features = features
        if (writer) {
            fake.agents = catalogue(capable().changed { put("canWriteTitles", true) })
            fake.change(FakeMachine.settings("titleWriter" to JsonNull))
        }
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        val link =
            if (sameConnection)
                object : MachineLink by fake {
                    override val state = MutableStateFlow(fake.state.value)
                }
            else fake
        machine = MachineSessions(link, "test", backgroundScope, MutableStateFlow(null), worker)
        machine.selected.value = "s"
        testScheduler.runCurrent()
    }

    @Test
    fun deleteRequiresTheSameArchiveAndTitle() = runTest {
        start(features = listOf(DELETE_SESSION))
        fake.archive("s")
        val old = target()
        for (sameTime in listOf(false, true)) {
            val deletion = RowTarget(machine, old.connection, old.epoch, old.row, old.section, true)
            fake.change(
                FakeMachine.session("s").sessionData {
                    put("archivedAt", if (sameTime) old.row.session.archivedAt else 42L)
                    if (sameTime) put("title", "New work")
                }
            )
            actions.choose(deletion, RowAction.DELETE)
            testScheduler.runCurrent()
            assertFalse(deletion.used)
        }
    }

    @Test
    fun anOlderServerDoesNotOfferSuggestions() = runTest {
        start(writer = true)
        fake.change(FakeMachine.session("s").sessionData { put("title", "Before") })
        testScheduler.runCurrent()
        assertFalse(target().suggests)
        actions.choose(target(), RowAction.SUGGEST)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.suggestName").isEmpty())
    }

    @Test
    fun suggestionUsesTheCurrentTitleAndUndoRestoresIt() = runTest {
        start(writer = true, features = listOf(SUGGEST_NAME))
        assertFalse(target().suggests)
        fake.change(FakeMachine.session("s").sessionData { put("title", "Before") })
        testScheduler.runCurrent()
        assertTrue(target().suggests)
        fake.change(FakeMachine.settings("titleWriter" to JsonPrimitive("api")))
        testScheduler.runCurrent()
        assertFalse(target().suggests)
        fake.change(FakeMachine.settings("titleWriter" to JsonNull))
        testScheduler.runCurrent()
        fake.answers("sessions.suggestName") { buildJsonObject { put("title", "After") } }
        actions.choose(target(), RowAction.SUGGEST)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("Before"), fake.params("sessions.suggestName").single()["title"])
        fake.change(FakeMachine.session("s").sessionData { put("title", "After") })
        actions.undo()
        testScheduler.runCurrent()
        assertEquals("Before", target().row.session.title)
        assertEquals(JsonPrimitive("After"), fake.params("sessions.rename").single()["expected"])
        fake.failNext("sessions.suggestName", "agent_unavailable", "Writer failed.")
        actions.choose(target(), RowAction.SUGGEST)
        testScheduler.runCurrent()
        assertEquals("Writer failed.", actions.failure)
        assertNull(actions.done)
        assertEquals("Before", target().row.session.title)
    }

    private fun target(id: String = "s"): RowTarget {
        val row = directory.sessions().single { it.id == id }
        return RowTarget(
            machine,
            machine.connection!!,
            directory.cursor!!.epoch,
            row,
            row.session.section(System.currentTimeMillis()),
        )
    }

    @Test
    fun undoUnpinRestoresTheMiddlePin() = runTest {
        start(features = listOf(RESTORE_PIN))
        for ((index, id) in listOf("s", "b", "c").withIndex()) {
            fake.change(FakeMachine.session(id).sessionData { put("pinnedAt", index + 1L) })
        }
        fun order() =
            homeList(directory.sessions().map { HomeRow("test", it) }, 10L).all.map { it.row.id }
        assertEquals(listOf("c", "b", "s"), order())
        actions.choose(target("b"), RowAction.UNPIN)
        testScheduler.runCurrent()
        assertEquals(listOf("c", "s", "b"), order())
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(listOf("c", "b", "s"), order())
    }

    @Test
    fun localCalendarAndElapsedTimeAcrossClockChange() {
        val zone = ZoneId.of("Europe/London")
        val now = Instant.parse("2026-03-29T00:30:00Z")
        fun check(choice: Snooze, expected: String, at: Instant = now) {
            assertEquals(Instant.parse(expected).toEpochMilli(), choice.until(at, zone))
        }
        check(Snooze.HOUR, "2026-03-29T01:30:00Z")
        check(Snooze.THREE, "2026-03-29T03:30:00Z")
        check(Snooze.TOMORROW, "2026-03-30T08:00:00Z")
        check(Snooze.MONDAY, "2026-03-30T08:00:00Z")
        check(Snooze.MONDAY, "2026-04-06T08:00:00Z", Instant.parse("2026-03-30T00:00:00Z"))
    }

    @Test
    fun snoozeBoundsAndWakeBeforeServerClock() = runTest {
        start()
        var now = 100L
        val rows = RowActions(machine) { now }
        val last = now + ProtocolLimits.MAX_SNOOZE_MS
        for (until in listOf(now, last + 1, UNTIL_WOKEN)) {
            rows.choose(target(), RowAction.SNOOZE, until = until)
            assertFalse(rows.busy("s"))
        }
        for (until in listOf(now + 1, last)) {
            rows.choose(target(), RowAction.SNOOZE, until = until)
            testScheduler.runCurrent()
            assertEquals("s", directory.home(now).snoozed.single().row.id)
            now = until
            assertTrue(directory.home(now).snoozed.isEmpty())
        }
        assertEquals(2, fake.params("sessions.snooze").size)
    }

    @Test
    fun independentWritesDoubleTapNoEventAndLostReply() = runTest {
        start()
        val gate = fake.hold("sessions.rename")
        val choice = target()
        actions.choose(choice, RowAction.RENAME, " title ")
        actions.choose(target(), RowAction.PIN)
        actions.choose(target("b"), RowAction.PIN)
        testScheduler.runCurrent()
        assertEquals(
            "b",
            fake.params("sessions.pin").single().getValue("session").jsonPrimitive.content,
        )
        assertTrue(actions.busy("s"))
        assertFalse(actions.busy("b"))
        gate.complete(Unit)
        testScheduler.runCurrent()
        actions.choose(choice, RowAction.RENAME, "title")
        assertFalse(actions.busy("s"))
        val before = directory.cursor
        actions.choose(target(), RowAction.RENAME, "title")
        testScheduler.runCurrent()
        assertEquals(before, directory.cursor)
        assertFalse(actions.busy("s"))
        fake.hold("sessions.pin")
        actions.choose(target(), RowAction.PIN)
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(actions.failure!!.contains("The outcome is unknown."))
        assertEquals(2, fake.params("sessions.pin").size)
    }

    @Test
    fun staleMachineMovedRowAndConnectionAreRejected() = runTest {
        start()
        val old = target()
        val other = MachineSessions(fake, "other", backgroundScope, MutableStateFlow(null), worker)
        other.rowActions.choose(old, RowAction.PIN)
        assertFalse(other.rowActions.busy("s"))
        worker.paused = true
        actions.choose(old, RowAction.SNOOZE, until = Snooze.HOUR.until())
        testScheduler.runCurrent()
        backgroundScope.launch {
            fake.change(FakeMachine.session("s").sessionData { put("state", "needs-you") })
        }
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.snooze").isEmpty())
        worker.paused = true
        actions.choose(target(), RowAction.PIN)
        testScheduler.runCurrent()
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
    }

    @Test
    fun epochAndArchiveInvalidateTheTarget() = runTest {
        start(true)
        worker.paused = true
        actions.choose(target(), RowAction.PIN)
        testScheduler.runCurrent()
        fake.restart()
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
        val row = target()
        fake.archive("s")
        testScheduler.runCurrent()
        actions.choose(row, RowAction.PIN)
        assertFalse(actions.busy("s"))
        assertNotNull(machine.composer)
        fake.restart()
        testScheduler.runCurrent()
        assertNull(machine.composer)
        assertNull(directory.session("s"))
        assertNotNull(machine.archives.lookupFailure)
    }

    @Test
    fun rejectedWritesReplaceTheBoundedMessageAndNeverChangeDirectory() = runTest {
        start()
        val before = directory
        for ((action, code) in
            listOf(
                RowAction.RENAME to "invalid_params",
                RowAction.SNOOZE to "invalid_params",
                RowAction.PIN to "session_archived",
                RowAction.UNREAD to "not_found",
                RowAction.RENAME to "unknown_method",
                RowAction.ARCHIVE to "session_busy",
                RowAction.ARCHIVE to "not_found",
                RowAction.ARCHIVE to "unknown_method",
            )) {
            val method = if (action == RowAction.UNREAD) "markUnread" else action.name.lowercase()
            fake.failNext("sessions.$method", code, code + "\n" + "x".repeat(400))
            actions.choose(target(), action, "ok", Snooze.HOUR.until())
            testScheduler.runCurrent()
            val message = actions.failure!!
            assertTrue(
                message.startsWith(
                    "Could not ${action.label.lowercase()} \"\u2068New session\u2069\". $code"
                )
            )
            assertFalse(message.contains('\n'))
            assertEquals(300, message.substringAfter("\". ").length)
            assertEquals(before, directory)
            assertFalse(actions.busy("s"))
        }
    }

    @Test
    fun activityAtTurnEndAndOnRequestRequiresItsCursorAndSendWakes() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        suspend fun read(seq: Long) {
            fake.call("sessions.markRead", markRead("s", seq).params)
            testScheduler.runCurrent()
        }
        read(1)
        assertTrue(target().row.session.unread)
        read(2)
        assertFalse(target().row.session.unread)
        fake.play("s", Turn.APPROVAL)
        testScheduler.runCurrent()
        assertTrue(target().row.session.unread)
        read(2)
        assertTrue(target().row.session.unread)
        read(3)
        assertFalse(target().row.session.unread)
        fake.call("sessions.stop", stopSession("s").params)
        testScheduler.runCurrent()
        actions.choose(target(), RowAction.SNOOZE, until = Snooze.HOUR.until())
        testScheduler.runCurrent()
        assertNotNull(target().row.session.snoozedUntil)
        machine.actions.send("s", "go")
        testScheduler.runCurrent()
        assertNull(target().row.session.snoozedUntil)
        assertFalse(target().row.session.unread)
    }

    @Test
    fun automaticMarksRequireTheSameVisibleStoreAndCurrentEpoch() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        val cursor = store.snapshot.value.cursor!!
        val reads = machine.reads
        reads.show(store, cursor.copy(epoch = "old"), machine.connection!!) { true }
        testScheduler.runCurrent()
        var visible = true
        worker.paused = true
        reads.show(store, cursor, machine.connection!!) { visible }
        testScheduler.runCurrent()
        visible = false
        worker.resume()
        testScheduler.runCurrent()
        reads.open("s") { false }
        testScheduler.runCurrent()
        machine.selected.value = "b"
        reads.show(store, cursor, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.markRead").isEmpty())
    }

    @Test
    fun reopeningAboveTheLatestReplyWaitsForItToBeShown() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        val cursor = store.snapshot.value.cursor!!
        machine.reads.open("s", alreadyShown = true) { true }
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.markRead").isEmpty())
        machine.reads.show(store, cursor, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertEquals(listOf(markRead("s", cursor.seq).params), fake.params("sessions.markRead"))
    }

    @Test
    fun reopeningDuringAnAutomaticCallStillClearsTheManualMark() = runTest {
        start()
        fake.call("sessions.markUnread", markUnread("s").params)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        val gate = fake.hold("sessions.markRead")
        machine.reads.show(store, store.snapshot.value.cursor!!, machine.connection!!) { true }
        testScheduler.runCurrent()
        machine.reads.open("s", alreadyShown = true) { true }
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.markRead").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(
            listOf(markRead("s", 0).params, markRead("s").params),
            fake.params("sessions.markRead"),
        )
        assertFalse(target().row.session.unread)
    }

    @Test
    fun delayedOpeningCannotClearANewerMarkOrCrossReconnect() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        worker.paused = true
        machine.reads.open("s") { true }
        testScheduler.runCurrent()
        backgroundScope.launch { fake.call("sessions.markUnread", markUnread("s").params) }
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        fake.drop()
        machine.reads.open("s") { true }
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.markRead").isEmpty())
        machine.reads.open("s") { true }
        testScheduler.runCurrent()
        assertEquals(markRead("s").params, fake.params("sessions.markRead").single())
        assertFalse(target().row.session.unread)
    }

    @Test
    fun renameDoesNotCancelAnOpeningOfAManuallyUnreadSession() = runTest {
        start()
        fake.call("sessions.markUnread", markUnread("s").params)
        testScheduler.runCurrent()
        worker.paused = true
        machine.reads.open("s") { true }
        testScheduler.runCurrent()
        backgroundScope.launch { fake.call("sessions.rename", renameSession("s", "new").params) }
        testScheduler.runCurrent()
        assertEquals("new", target().row.session.title)
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(listOf(markRead("s").params), fake.params("sessions.markRead"))
        assertFalse(target().row.session.unread)
    }

    @Test
    fun lostOpeningAllowsOnlyASequenceReadAfterReconnect() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        fake.stall("sessions.markRead")
        machine.reads.open("s") { true }
        testScheduler.runCurrent()
        assertEquals(listOf(markRead("s").params), fake.params("sessions.markRead"))
        fake.drop()
        testScheduler.runCurrent()
        fake.connect()
        fake.call("sessions.markUnread", markUnread("s").params)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        machine.reads.show(store, store.snapshot.value.cursor!!, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertEquals(
            listOf(markRead("s").params, markRead("s", 2).params),
            fake.params("sessions.markRead"),
        )
        assertTrue(target().row.session.unread)
    }

    @Test
    fun refusedOpeningWaitsForANewCursorOrFreshOpening() = runTest {
        start()
        fake.call("sessions.markUnread", markUnread("s").params)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        fake.failNext("sessions.markRead", "unknown_method", "Older server")
        machine.reads.open("s") { true }
        machine.reads.show(store, store.snapshot.value.cursor!!, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertEquals(listOf(markRead("s").params), fake.params("sessions.markRead"))
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        machine.reads.show(store, store.snapshot.value.cursor!!, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertEquals(
            listOf(markRead("s").params, markRead("s", 2).params),
            fake.params("sessions.markRead"),
        )
    }

    @Test
    fun sameSessionOnAnotherTimelineCannotMarkRead() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        val cursor = store.snapshot.value.cursor!!
        val other = SessionActions(fake, { "other" }, backgroundScope, worker).open("s")
        testScheduler.runCurrent()
        assertTrue(other.snapshot.value.current)
        assertEquals(cursor, other.snapshot.value.cursor)
        machine.reads.show(other, cursor, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.markRead").isEmpty())
    }

    @Test
    fun anOlderDisplayedCursorCannotMarkANewerTimelineRead() = runTest {
        start()
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        val cursor = store.snapshot.value.cursor!!
        machine.reads.show(store, cursor.copy(seq = cursor.seq - 1), machine.connection!!) { true }
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.markRead").isEmpty())
    }

    @Test fun pinRechecksThePinState() = changeBeforeDispatch(RowAction.PIN)

    @Test fun renameRechecksTheOriginalTitle() = changeBeforeDispatch(RowAction.RENAME)

    private fun changeBeforeDispatch(action: RowAction) = runTest {
        start()
        worker.paused = true
        actions.choose(target(), action, "mine")
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        backgroundScope.launch {
            fake.change(
                FakeMachine.session("s").sessionData {
                    put("pinnedAt", 1)
                    if (action == RowAction.RENAME) put("title", "theirs")
                }
            )
        }
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertFalse(actions.busy("s"))
        assertTrue(fake.params("sessions.pin").isEmpty())
        assertTrue(fake.params("sessions.rename").isEmpty())
    }

    @Test
    fun openingRefusedBeforeSubscriptionSkipsTheInitialCursor() = runTest {
        start()
        machine.selected.value = null
        testScheduler.runCurrent()
        machine.actions.forgetLeft()
        fake.call("sessions.markUnread", markUnread("s").params)
        val gate = fake.hold("timeline.subscribe")
        fake.failNext("sessions.markRead", "unknown_method", "Older server")
        machine.selected.value = "s"
        machine.reads.open("s") { true }
        testScheduler.runCurrent()
        val store = machine.timeline.value!!
        assertNull(store.snapshot.value.cursor)
        gate.complete(Unit)
        testScheduler.runCurrent()
        machine.reads.show(store, store.snapshot.value.cursor!!, machine.connection!!) { true }
        testScheduler.runCurrent()
        assertEquals(listOf(markRead("s").params), fake.params("sessions.markRead"))
        machine.reads.open("s") { true }
        testScheduler.runCurrent()
        assertEquals(List(2) { markRead("s").params }, fake.params("sessions.markRead"))
        assertFalse(target().row.session.unread)
    }

    @Test
    fun archiveRequiresAnIdleRowOnTheSameConnectionAtDispatch() = runTest {
        start()
        for (change in listOf("working", "hold", "reconnect")) {
            worker.paused = true
            actions.choose(target(), RowAction.ARCHIVE)
            testScheduler.runCurrent()
            if (change == "reconnect") {
                fake.drop()
                fake.connect()
            } else
                backgroundScope.launch {
                    fake.change(
                        FakeMachine.session("s").sessionData {
                            put("state", "working")
                            if (change == "hold")
                                putJsonObject("hold") {
                                    put("until", 99)
                                    put("reason", "busy")
                                }
                        }
                    )
                }
            testScheduler.runCurrent()
            worker.resume()
            testScheduler.runCurrent()
            assertTrue(fake.params("sessions.archive").isEmpty())
            fake.change(FakeMachine.session("s"))
            testScheduler.runCurrent()
        }
        val old = target()
        val replacement =
            MachineSessions(fake, "other", backgroundScope, MutableStateFlow(null), worker)
        replacement.rowActions.choose(old, RowAction.ARCHIVE)
        fake.drop()
        actions.choose(old, RowAction.ARCHIVE)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.archive").isEmpty())
    }

    @Test
    fun undoSendsDeadlineOnlyWhenSupported() = runTest {
        for (features in listOf(emptyList(), listOf(CHECKED_SESSION_ACTIONS))) {
            start(features = features)
            val until = System.currentTimeMillis() + 60000
            actions.choose(target(), RowAction.SNOOZE, until = until)
            testScheduler.runCurrent()
            actions.undo()
            testScheduler.runCurrent()
            val expected = JsonPrimitive(until).takeIf { features.isNotEmpty() }
            assertEquals(expected, fake.params("sessions.snooze").last()["expected"])
        }
    }

    @Test
    fun replacementSnoozeDismissesUndo() = runTest {
        start()
        val until = System.currentTimeMillis() + 60000
        actions.choose(target(), RowAction.SNOOZE, until = until)
        testScheduler.runCurrent()
        assertNotNull(actions.done)
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until + 1000) })
        testScheduler.runCurrent()
        assertNull(actions.done)
    }

    @Test
    fun undoCannotWakeAReplacementSnooze() = runTest {
        start()
        val until = System.currentTimeMillis() + 60000
        actions.choose(target(), RowAction.SNOOZE, until = until)
        testScheduler.runCurrent()
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until + 1000) })
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(until + 1000, target().row.session.snoozedUntil)
    }

    @Test
    fun renameChecksAnEmptyOriginalTitle() = runTest {
        start(features = listOf(CHECKED_SESSION_ACTIONS))
        actions.choose(target(), RowAction.RENAME, "Mine")
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(""), fake.params("sessions.rename").single()["expected"])
    }

    @Test
    fun undoArchiveRestoresChildSnooze() = runTest {
        start(features = listOf(CHECKED_SESSION_ACTIONS))
        val until = System.currentTimeMillis() + 60000
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("snoozedUntil", until)
            }
        )
        actions.choose(target(), RowAction.ARCHIVE)
        testScheduler.runCurrent()
        fake.archive("b")
        fake.archive("b", false)
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(until, target("b").row.session.snoozedUntil)
        assertEquals(JsonNull, fake.params("sessions.snooze").single()["expected"])
    }

    @Test
    fun archiveUndoLeavesANewerSnoozeAlone() = runTest {
        start()
        val until = System.currentTimeMillis() + 60000
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until) })
        actions.choose(target(), RowAction.ARCHIVE)
        testScheduler.runCurrent()
        fake.archive("s", false)
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until + 1000) })
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(until + 1000, target().row.session.snoozedUntil)
        assertTrue(fake.params("sessions.snooze").isEmpty())
    }

    @Test
    fun manualRenameSendsTheTitleThatWasEdited() = runTest {
        start()
        fake.change(FakeMachine.session("s").sessionData { put("title", "Before") })
        val original = target()
        actions.choose(original, RowAction.RENAME, "Edited")
        testScheduler.runCurrent()
        assertEquals(
            JsonPrimitive(original.row.session.title),
            fake.params("sessions.rename").single()["expected"],
        )
    }

    @Test
    fun undoArchiveRestoresTheSnoozeOfASubagentArchivedWithItsParent() = runTest {
        start()
        val wake = System.currentTimeMillis() + 3600000
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("snoozedUntil", wake)
            }
        )
        actions.choose(target(), RowAction.ARCHIVE)
        testScheduler.runCurrent()
        fake.archive("b")
        assertNull(target("b").row.session.snoozedUntil)
        fake.archive("b", false)
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(wake, target("b").row.session.snoozedUntil)
    }

    @Test
    fun undoArchiveRestoresOnlyAnUnexpiredSnoozeAfterSuccess() = runTest {
        start(features = listOf(MANUAL_WAKE))
        val start = System.currentTimeMillis()
        val wake = start + 60000
        suspend fun checkUndo(until: Long, expired: Boolean = false, refused: Boolean = false) {
            var now = start
            val rows = RowActions(machine) { now }
            fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until) })
            rows.choose(target(), RowAction.ARCHIVE)
            testScheduler.runCurrent()
            assertNull(target().row.session.snoozedUntil)
            val count = fake.params("sessions.snooze").size
            if (refused) fake.sessionLimit = 1
            if (expired) now = wake
            rows.undo()
            testScheduler.runCurrent()
            assertEquals(refused, target().section == Section.ARCHIVED)
            if (refused || expired) assertEquals(count, fake.params("sessions.snooze").size)
            else assertEquals(until, target().row.session.snoozedUntil)
        }
        checkUndo(UNTIL_WOKEN)
        checkUndo(wake)
        checkUndo(wake, expired = true)
        checkUndo(UNTIL_WOKEN, refused = true)
    }

    @Test
    fun archiveWaitsForEventsAndUnarchiveWaitsForRoom() = runTest {
        start()
        fake.change(
            FakeMachine.session("s").sessionData {
                put("pinnedAt", 1)
                put("snoozedUntil", MAX_SAFE_INTEGER)
            }
        )
        testScheduler.runCurrent()
        fake.holdDirectory = true
        actions.choose(target(), RowAction.ARCHIVE)
        actions.choose(target(), RowAction.ARCHIVE)
        testScheduler.runCurrent()
        assertEquals(archiveSession("s", true).params, fake.params("sessions.archive").single())
        assertEquals(2, directory.projectList(null).chosen.count)
        fake.flushDirectory()
        testScheduler.runCurrent()
        val archived = target()
        assertNull(archived.row.session.pinnedAt)
        assertNull(archived.row.session.snoozedUntil)
        assertEquals(1, directory.projectList(null).chosen.count)
        assertEquals(
            listOf(RowAction.RENAME, RowAction.UNREAD, RowAction.UNARCHIVE),
            archived.row.session.choices(archived.section),
        )
        fake.sessionLimit = 1
        actions.choose(archived, RowAction.UNARCHIVE)
        testScheduler.runCurrent()
        assertNotNull(actions.failure)
        assertEquals(Section.ARCHIVED, target().section)
        fake.sessionLimit = 2
        val held = fake.hold("sessions.archive")
        actions.choose(target(), RowAction.UNARCHIVE)
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        assertEquals(2, directory.projectList(null).chosen.count)
        fake.drop()
        held.complete(Unit)
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(actions.failure!!.contains("outcome is unknown"))
        assertEquals(3, fake.params("sessions.archive").size)
    }
}
