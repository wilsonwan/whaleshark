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

internal const val LIST_SERVER = "00000000-0000-4000-8000-000000000001"

internal fun listComputer(server: String = LIST_SERVER) = buildJsonObject {
    put("id", "server")
    put("kind", "machine")
    put("seq", 1)
    putJsonObject("data") {
        put("name", "Desk")
        put("serverId", server)
    }
}

internal fun ListChanges.rowOn(snapshot: DirectorySnapshot, session: String = "s"): OfflineRow {
    val view = shown(snapshot)
    return checkNotNull(target(checkNotNull(view.sessionRow(checkNotNull(view.session(session))))))
}

class RowActionsTest {
    @get:org.junit.Rule val folder = org.junit.rules.TemporaryFolder()
    private val storage by lazy { ListChangeFiles { folder.root } }

    private suspend fun TestScope.offline(
        features: List<String> = listOf(CHECKED_SESSION_LIST_WRITES, MANUAL_WAKE)
    ): ListChanges {
        start(features = features)
        fake.change(listComputer())
        fake.change(FakeMachine.session("c"))
        val changes = machine.listChanges
        changes.start(storage, StandardTestDispatcher(testScheduler))
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        return changes
    }

    @Test
    fun threeChangesSurviveRestartAndOneNewerSessionWins() = runTest {
        val changes = offline()
        val pin = changes.rowOn(directory, "b")
        changes.choose(changes.rowOn(directory), RowAction.ARCHIVE)
        changes.choose(pin, RowAction.PIN)
        changes.choose(changes.rowOn(directory, "c"), RowAction.SNOOZE, UNTIL_WOKEN)
        testScheduler.runCurrent()
        assertEquals(3, storage.read("test").size)
        assertNull((directory.session("s")!!.data as EntityData.Session).archivedAt)
        assertNotNull(
            (changes.shown(directory).session("s")!!.data as EntityData.Session).archivedAt
        )
        machine.cancel()
        machine = MachineSessions(fake, "test", backgroundScope, MutableStateFlow(null), worker)
        machine.listChanges.start(storage, StandardTestDispatcher(testScheduler))
        testScheduler.runCurrent()
        assertEquals(3, machine.listChanges.waiting.size)
        fake.change(FakeMachine.session("c").sessionData { put("title", "Newer") })
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(storage.read("test").isEmpty())
        assertTrue(fake.params("sessions.snooze").isEmpty())
        assertTrue(actions.failure.orEmpty().contains("Snooze"))
        assertNotNull((directory.session("s")!!.data as EntityData.Session).archivedAt)
        val guard = fake.params("sessions.pin").single().getValue("ifUnchanged").jsonObject
        assertEquals(pin.revision.seq, guard.getValue("seq").jsonPrimitive.long)
        assertEquals(pin.revision.epoch, guard.getValue("epoch").jsonPrimitive.content)
        assertNotNull((directory.session("b")!!.data as EntityData.Session).pinnedAt)
    }

    @Test
    fun pinThenSnoozeUsesTheConfirmedPinRevisionEvenAfterRestart() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        changes.choose(changes.rowOn(directory), RowAction.SNOOZE, UNTIL_WOKEN)
        testScheduler.runCurrent()
        assertEquals(2, storage.read("test").size)
        val gate = fake.stall("sessions.snooze")
        fake.connect()
        testScheduler.runCurrent()
        val pinned = directory.session("s")!!
        assertNotNull((pinned.data as EntityData.Session).pinnedAt)
        val pending = storage.read("test").single()
        assertEquals(RowAction.SNOOZE, pending.action)
        assertEquals(Cursor(fake.epoch, pinned.seq), pending.revision)
        fake.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        machine.cancel()
        machine = MachineSessions(fake, "test", backgroundScope, MutableStateFlow(null), worker)
        machine.listChanges.start(storage, StandardTestDispatcher(testScheduler))
        testScheduler.runCurrent()
        fake.connect()
        testScheduler.runCurrent()
        val row = directory.session("s")!!.data as EntityData.Session
        assertNotNull(row.pinnedAt)
        assertEquals(UNTIL_WOKEN, row.snoozedUntil)
        assertEquals(1, fake.params("sessions.pin").size)
        assertEquals(pending.call().params, fake.params("sessions.snooze").last())
        assertTrue(storage.read("test").isEmpty())
        assertNull(actions.failure)
    }

    private suspend fun TestScope.wakeOffline(): ListChanges {
        val changes = offline()
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", UNTIL_WOKEN) })
        fake.connect()
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        changes.choose(changes.rowOn(directory), RowAction.WAKE)
        testScheduler.runCurrent()
        return changes
    }

    @Test
    fun wakeThenSnoozeAgainReplacesTheDeadlineInOneCheckedWrite() = runTest {
        val changes = wakeOffline()
        val revision = changes.waiting.single().revision
        val until = inAnHour(System.currentTimeMillis())
        changes.choose(changes.rowOn(directory), RowAction.SNOOZE, until)
        testScheduler.runCurrent()
        assertEquals(until, storage.read("test").single().until)
        assertEquals(until, changes.rowOn(directory).row.session.snoozedUntil)
        fake.connect()
        testScheduler.runCurrent()
        assertNull(actions.failure)
        assertEquals(
            snoozeSession("s", until, ifUnchanged = revision).params,
            fake.params("sessions.snooze").single(),
        )
        assertEquals(until, (directory.session("s")!!.data as EntityData.Session).snoozedUntil)
        assertTrue(storage.read("test").isEmpty())
    }

    @Test
    fun cancellingOnlyTheWakeKeepsThePinOnTheSnoozedSession() = runTest {
        val changes = wakeOffline()
        val wake = changes.waiting.single()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        changes.cancel(wake)
        testScheduler.runCurrent()
        assertEquals(RowAction.PIN, storage.read("test").single().action)
        fake.connect()
        testScheduler.runCurrent()
        assertNull(actions.failure)
        assertTrue(fake.params("sessions.snooze").isEmpty())
        assertEquals(
            pinSession("s", true, ifUnchanged = wake.revision).params,
            fake.params("sessions.pin").single(),
        )
        val row = directory.session("s")!!.data as EntityData.Session
        assertNotNull(row.pinnedAt)
        assertEquals(UNTIL_WOKEN, row.snoozedUntil)
        assertTrue(changes.waiting.isEmpty())
    }

    @Test
    fun wakeThenPinReplaysBothChoicesOnOneConnection() = runTest {
        val changes = wakeOffline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        fake.connect()
        testScheduler.runCurrent()
        val row = directory.session("s")!!.data as EntityData.Session
        assertNull(row.snoozedUntil)
        assertNotNull(row.pinnedAt)
        assertTrue(changes.waiting.isEmpty())
        assertNull(actions.failure)
    }

    @Test
    fun anEditAfterThePinButBeforeItsReplyStillPreventsTheSnooze() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        changes.choose(changes.rowOn(directory), RowAction.SNOOZE, UNTIL_WOKEN)
        testScheduler.runCurrent()
        val gate = fake.hold("sessions.pin")
        fake.connect()
        testScheduler.runCurrent()
        val pinned = directory.session("s")!!.data as EntityData.Session
        fake.change(
            FakeMachine.session("s").sessionData {
                put("pinnedAt", checkNotNull(pinned.pinnedAt))
                put("title", "Edited elsewhere")
            }
        )
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.snooze").isEmpty())
        assertTrue(actions.failure.orEmpty().contains("skipped Snooze"))
        assertTrue(storage.read("test").isEmpty())
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun oppositeChoicesUndoAndExpiredSnoozesStayLocal() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        changes.choose(changes.rowOn(directory), RowAction.UNPIN)
        testScheduler.runCurrent()
        assertTrue(storage.read("test").isEmpty())
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(RowAction.PIN, changes.waiting.single().action)
        changes.cancel(changes.waiting.single())
        testScheduler.runCurrent()
        val due =
            WaitingChange(LIST_SERVER, Cursor(fake.epoch, 2), "b", RowAction.SNOOZE, 1000, 1500)
        storage.write("test", listOf(due)) { true }
        val restarted = ListChanges(machine) { 1000L + testScheduler.currentTime }
        restarted.start(storage, StandardTestDispatcher(testScheduler))
        testScheduler.runCurrent()
        assertEquals(due, restarted.waiting.single())
        testScheduler.advanceTimeBy(501)
        testScheduler.runCurrent()
        assertTrue(restarted.waiting.isEmpty())
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
        assertTrue(fake.params("sessions.snooze").isEmpty())
    }

    @Test
    fun aRunningSessionCannotBeArchivedAndAWakeIsAnExplicitNull() = runTest {
        val changes = offline()
        fake.change(FakeMachine.session("b").sessionData { put("state", "working") })
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", UNTIL_WOKEN) })
        fake.connect()
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        val running = changes.rowOn(directory, "b")
        assertFalse(RowAction.ARCHIVE in running.choices)
        val snoozed = changes.rowOn(directory)
        changes.choose(snoozed, RowAction.WAKE)
        testScheduler.runCurrent()
        assertNull(
            (changes.shown(directory).session("s")!!.data as EntityData.Session).snoozedUntil
        )
        fake.connect()
        testScheduler.runCurrent()
        val call = fake.params("sessions.snooze").single()
        assertEquals(JsonNull, call.getValue("until"))
        assertEquals(
            snoozed.revision.seq,
            call.getValue("ifUnchanged").jsonObject.getValue("seq").jsonPrimitive.long,
        )
        assertTrue(changes.waiting.isEmpty())
    }

    @Test
    fun undoWhileTheSenderIsWaitingMakesNoCall() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        worker.paused = true
        fake.connect()
        testScheduler.runCurrent()
        actions.undo()
        testScheduler.runCurrent()
        assertTrue(storage.read("test").isEmpty())
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
    }

    @Test
    fun aRefusalRestoresTheConfirmedRowAndExplainsIt() = runTest {
        val changes = offline()
        val target = changes.rowOn(directory)
        changes.choose(target, RowAction.SNOOZE, System.currentTimeMillis() + 366L * 86400000)
        testScheduler.runCurrent()
        assertTrue(changes.waiting.isEmpty())
        val wake = System.currentTimeMillis() + 3600000L
        changes.choose(target, RowAction.SNOOZE, wake)
        testScheduler.runCurrent()
        assertEquals(wake, storage.read("test").single().until)
        fake.failNext("sessions.snooze", "session_busy", "Finishing a task.")
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(changes.waiting.isEmpty())
        assertNull(
            (changes.shown(directory).session("s")!!.data as EntityData.Session).snoozedUntil
        )
        assertTrue(actions.failure.orEmpty().contains("Finishing a task."))
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.snooze").size)
    }

    @Test
    fun aNewEpochCannotReceiveThePreviousChange() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        fake.restart()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
        assertTrue(actions.failure.orEmpty().contains("list was replaced"))
        assertTrue(storage.read("test").isEmpty())
    }

    @Test
    fun aNewPairingWithTheSameServerStartsWithNoChanges() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        changes.endPairing()
        assertTrue(storage.read("test").isEmpty())
        assertNull(changes.target(directory.sessions().first()))
        assertNull(actions.done)
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
    }

    @Test
    fun aLostReplyIsReconciledBeforeAnyRetry() = runTest {
        val changes = offline()
        changes.choose(changes.rowOn(directory), RowAction.PIN)
        testScheduler.runCurrent()
        val gate = fake.hold("sessions.pin")
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.pin").size)
        fake.drop()
        testScheduler.runCurrent()
        assertEquals(1, storage.read("test").size)
        gate.complete(Unit)
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(storage.read("test").isEmpty())
        assertEquals(1, fake.params("sessions.pin").size)
    }

    @Test
    fun olderServersCannotAcceptAnUncheckedReplay() = runTest {
        val changes = offline(listOf(CHECKED_SESSION_LIST_WRITES))
        val target = changes.rowOn(directory)
        changes.choose(target, RowAction.SNOOZE, UNTIL_WOKEN)
        testScheduler.runCurrent()
        assertTrue(changes.waiting.isEmpty())
        changes.choose(target, RowAction.PIN)
        testScheduler.runCurrent()
        fake.features = emptyList()
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(actions.failure.orEmpty().contains("no longer supports"))
        assertTrue(changes.waiting.isEmpty())
        assertTrue(fake.params("sessions.pin").isEmpty())
        fake.drop()
        testScheduler.runCurrent()
        assertNull(changes.target(directory.sessions().first()))
    }

    @Test
    fun anotherComputerCanFinishWhileOneIsStillAway() = runTest {
        val first = offline()
        first.choose(first.rowOn(directory), RowAction.PIN)
        val other =
            FakeMachine(
                backgroundScope,
                listOf(listComputer(), FakeMachine.project(), FakeMachine.session("s")),
            )
        other.features = listOf(CHECKED_SESSION_LIST_WRITES)
        other.connect()
        val second =
            MachineSessions(other, "second", backgroundScope, MutableStateFlow(null), worker)
        second.listChanges.start(storage, StandardTestDispatcher(testScheduler))
        testScheduler.runCurrent()
        other.drop()
        testScheduler.runCurrent()
        second.listChanges.choose(
            second.listChanges.rowOn(other.directory.snapshot.value),
            RowAction.PIN,
        )
        testScheduler.runCurrent()
        other.connect()
        testScheduler.runCurrent()
        assertEquals(1, other.params("sessions.pin").size)
        assertTrue(storage.read("second").isEmpty())
        assertEquals(1, storage.read("test").size)
        fake.change(listComputer("22222222-2222-4222-8222-222222222222"))
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.pin").isEmpty())
        assertTrue(first.waiting.isEmpty())
        assertTrue(actions.failure.orEmpty().contains("computer changed"))
    }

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

    private val selection = SessionSelection()

    private fun MachineSessions.homeSource() =
        HomeSource(
            machineId,
            name,
            MachineIcon.LAPTOP,
            connection,
            link.directory.snapshot.value,
            this,
        )

    private fun pick(
        vararg ids: String,
        computers: List<MachineSessions> = listOf(machine),
    ): SelectedSessions {
        val sources = computers.map { it.homeSource() }.associateBy { it.id }
        val rows =
            sources.values.flatMap { source ->
                ids.mapNotNull { id ->
                    source.directory.session(id)?.let(source.directory::sessionRow)?.let {
                        HomeRow(source.id, it)
                    }
                }
            }
        val now = System.currentTimeMillis()
        selection.begin()
        selection.all(rows, sources, now)
        return selection.choices(rows, sources, now)
    }

    private fun TestScope.submit(batch: SessionBatch, until: Long? = null): ListResult {
        selection.submit(backgroundScope, batch, until)
        testScheduler.runCurrent()
        assertFalse(selection.selecting)
        assertFalse(selection.busy)
        assertNull(actions.done)
        return checkNotNull(selection.result)
    }

    private fun TestScope.undo(last: ListResult) {
        selection.undo(backgroundScope, last)
        testScheduler.runCurrent()
        assertFalse(selection.busy)
        assertNull(actions.done)
    }

    @Test
    fun mixedRowsOfferOnlyTheActionsThatApplyToEach() = runTest {
        start(features = listOf(MANUAL_WAKE))
        fake.change(FakeMachine.session("b").sessionData { put("pinnedAt", 2) })
        fake.change(FakeMachine.session("asleep").sessionData { put("snoozedUntil", UNTIL_WOKEN) })
        fake.change(FakeMachine.session("archived").sessionData { put("archivedAt", 9) })
        fake.change(
            FakeMachine.session("busy").sessionData {
                put("state", "working")
                put("unread", true)
            }
        )
        val options = pick("s", "b", "asleep", "archived", "busy")
        assertEquals(5, options.count)
        assertEquals("Pin (2)", options.batch(RowAction.PIN).label)
        assertEquals("Unpin (1)", options.batch(RowAction.UNPIN).label)
        assertEquals("Mark as unread (4)", options.batch(RowAction.UNREAD).label)
        assertEquals("Archive (3)", options.batch(RowAction.ARCHIVE).label)
        assertEquals("Unarchive (1)", options.batch(RowAction.UNARCHIVE).label)
        assertEquals("Wake now (1)", options.batch(RowAction.WAKE).label)
        val snooze = options.batch(RowAction.SNOOZE)
        assertEquals("Snooze (3)", snooze.label)
        assertTrue(snooze.manualWake)
        val last = submit(options.batch(RowAction.UNREAD))
        assertEquals("4 sessions marked as unread, 1 skipped", last.text)
        assertFalse(last.undoable)
        assertEquals(4, fake.params("sessions.markUnread").size)
        assertTrue(fake.params("sessions.markRead").isEmpty())
    }

    @Test
    fun oneUndoCoversTwoComputersWithMatchingIdsAndSkipsOnlyTheFailedAndIneligibleRows() = runTest {
        start(features = listOf(MANUAL_WAKE, CHECKED_SESSION_ACTIONS))
        fake.change(FakeMachine.session("s").sessionData { put("title", "Make a map") })
        fake.change(FakeMachine.session("asleep").sessionData { put("snoozedUntil", UNTIL_WOKEN) })
        val other =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        other.connect()
        val away = MachineSessions(other, "travel", backgroundScope, MutableStateFlow(null), worker)
        testScheduler.runCurrent()
        val batch =
            pick("s", "b", "asleep", computers = listOf(machine, away)).batch(RowAction.SNOOZE)
        assertFalse(batch.manualWake)
        val until = inAnHour(System.currentTimeMillis())
        fake.failNext("sessions.snooze", "session_busy", "Finishing a task.")
        val last = submit(batch, until)
        assertEquals("2 sessions snoozed, 1 skipped, 1 failed", last.text)
        val failure = last.failures.single()
        assertTrue(failure.contains("Make a map"))
        assertTrue(failure.contains("test"))
        assertTrue(failure.contains("Finishing a task."))
        assertTrue(last.undoable)
        assertNull(away.rowActions.done)
        assertEquals(
            snoozeSession("b", until, checking = true).params,
            fake.params("sessions.snooze").last(),
        )
        assertEquals(snoozeSession("s", until).params, other.params("sessions.snooze").single())
        undo(last)
        assertEquals(snoozeSession("b", null, until).params, fake.params("sessions.snooze").last())
        assertEquals(snoozeSession("s", null).params, other.params("sessions.snooze").last())
        assertEquals(UNTIL_WOKEN, target("asleep").row.session.snoozedUntil)
        assertNull(selection.result)
        assertNull(away.rowActions.done)
    }

    @Test
    fun selectionAndUndoNeverFollowAReplacementConnection() = runTest {
        start()
        val pending = pick("s", "b").batch(RowAction.ARCHIVE)
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        val current = machine.homeSource()
        val rows = current.directory.sessions().map { HomeRow(current.id, it) }
        val picked =
            selection.choices(rows, mapOf(current.id to current), System.currentTimeMillis())
        assertEquals(2, picked.count)
        assertEquals(0, picked.batch(RowAction.ARCHIVE).eligible)
        assertEquals(2, submit(pending).skipped)
        assertTrue(fake.params("sessions.archive").isEmpty())
        val result = submit(pick("s", "b").batch(RowAction.ARCHIVE))
        assertEquals(2, result.succeeded)
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        undo(result)
        assertEquals(2, selection.result?.skipped)
        assertEquals(2, fake.params("sessions.archive").size)
    }

    @Test
    fun aHeldWritePreventsRepeatSubmissionAndLaterTargetsAreCheckedAgain() = runTest {
        start()
        val gate = fake.hold("sessions.archive")
        val batch = pick("s", "b").batch(RowAction.ARCHIVE)
        selection.submit(backgroundScope, batch)
        testScheduler.runCurrent()
        assertFalse(selection.selecting)
        assertTrue(selection.busy)
        assertTrue(actions.busy("s"))
        selection.begin()
        selection.submit(backgroundScope, batch)
        assertFalse(selection.selecting)
        fake.change(FakeMachine.session("b").sessionData { put("state", "working") })
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("1 session archived, 1 skipped", selection.result?.text)
        assertEquals(listOf(archiveSession("s", true).params), fake.params("sessions.archive"))
    }

    @Test
    fun aNewChildOrChangedDeadlineOnTheWorkerCancelsTheStaleWrite() = runTest {
        start(features = listOf(CHECKED_SESSION_ACTIONS))
        worker.paused = true
        selection.submit(backgroundScope, pick("s").batch(RowAction.ARCHIVE))
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        backgroundScope.launch {
            fake.change(FakeMachine.session("b").sessionData { put("parent", "s") })
        }
        testScheduler.runCurrent()
        assertEquals("s", directory.parentOf("b"))
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(1, selection.result?.skipped)
        assertTrue(fake.params("sessions.archive").isEmpty())
        val until = inAnHour(System.currentTimeMillis())
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until) })
        worker.paused = true
        selection.submit(backgroundScope, pick("s").batch(RowAction.WAKE))
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        backgroundScope.launch {
            fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until + 1000) })
        }
        testScheduler.runCurrent()
        assertEquals(until + 1000, target().row.session.snoozedUntil)
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(1, selection.result?.skipped)
        assertTrue(fake.params("sessions.snooze").isEmpty())
    }

    @Test
    fun snoozeUsesOneTimeAndUndoLeavesAChangedSnoozeAlone() = runTest {
        start(features = listOf(CHECKED_SESSION_ACTIONS))
        val until = inAnHour(System.currentTimeMillis())
        val last = submit(pick("s", "b").batch(RowAction.SNOOZE), until)
        assertEquals(
            listOf("s", "b").map { snoozeSession(it, until, checking = true).params },
            fake.params("sessions.snooze"),
        )
        fake.change(FakeMachine.session("s").sessionData { put("snoozedUntil", until + 1) })
        undo(last)
        assertEquals(3, fake.params("sessions.snooze").size)
        assertEquals(snoozeSession("b", null, until).params, fake.params("sessions.snooze").last())
        assertEquals(until + 1, target().row.session.snoozedUntil)
        assertEquals("1 session restored, 1 skipped", selection.result?.text)
        assertFalse(checkNotNull(selection.result).undoable)
    }

    @Test
    fun undoWakeRestoresEachTimeIncludingUntilIWakeIt() = runTest {
        start(features = listOf(MANUAL_WAKE, CHECKED_SESSION_ACTIONS))
        val until = inAnHour(System.currentTimeMillis())
        val times = mapOf("s" to until, "b" to UNTIL_WOKEN)
        for ((id, time) in times) fake.change(
            FakeMachine.session(id).sessionData { put("snoozedUntil", time) }
        )
        val result = submit(pick("s", "b").batch(RowAction.WAKE))
        assertEquals(
            times.map { (id, time) -> snoozeSession(id, null, time).params },
            fake.params("sessions.snooze"),
        )
        assertTrue(directory.home(System.currentTimeMillis()).snoozed.isEmpty())
        undo(result)
        assertEquals(
            times.map { (id, time) -> snoozeSession(id, time, checking = true).params },
            fake.params("sessions.snooze").takeLast(2),
        )
        assertEquals(
            times.values.toList(),
            directory.home(System.currentTimeMillis()).snoozed.map { it.row.session.snoozedUntil },
        )
        assertNull(selection.result)
    }

    @Test
    fun unpinUndoRestoresPinOrderAndLeavesRestoreOffForOlderServers() = runTest {
        for (features in listOf(emptyList(), listOf(RESTORE_PIN))) {
            start(features = features)
            for ((index, id) in listOf("s", "b", "c").withIndex()) fake.change(
                FakeMachine.session(id).sessionData { put("pinnedAt", index + 1L) }
            )
            val last = submit(pick("c", "b").batch(RowAction.UNPIN))
            undo(last)
            assertEquals(listOf("c", "b", "s"), directory.home().all.map { it.row.id })
            val sent = fake.params("sessions.pin").takeLast(2)
            assertEquals(
                pinSession("b", true, 2L.takeIf { RESTORE_PIN in features }).params,
                sent.first(),
            )
            assertEquals(
                pinSession("c", true, 3L.takeIf { RESTORE_PIN in features }).params,
                sent.last(),
            )
            assertNull(selection.result)
        }
    }

    @Test
    fun pinUsesListOrderAndUndoChecksEachPin() = runTest {
        start()
        val last = submit(pick("s", "b").batch(RowAction.PIN))
        assertEquals(listOf("s", "b"), directory.home().all.map { it.row.id })
        fake.change(FakeMachine.session("b").sessionData { put("pinnedAt", 600) })
        undo(last)
        assertNull(target().row.session.pinnedAt)
        assertEquals(600L, target("b").row.session.pinnedAt)
        assertEquals(1, selection.result?.skipped)
    }

    private fun archiveFamilyTogether(child: String = "b") {
        fake.sends("sessions.archive") { params ->
            val archived = params.getValue("archived").jsonPrimitive.boolean
            val stamp = 100L.takeIf { archived }
            fake.change(
                FakeMachine.session("s").sessionData {
                    put("archivedAt", stamp)
                    put("pinnedAt", 30L.takeUnless { archived })
                }
            )
            fake.change(
                FakeMachine.session(child).sessionData {
                    put("parent", "s")
                    put("archivedAt", stamp)
                }
            )
            null
        }
    }

    @Test
    fun oneParentRequestAndOneUndoRestoreTheGroupAndItsChildSnooze() = runTest {
        start(features = listOf(CHECKED_SESSION_ACTIONS, MANUAL_WAKE))
        fake.change(FakeMachine.session("s").sessionData { put("pinnedAt", 30) })
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("snoozedUntil", UNTIL_WOKEN)
            }
        )
        fake.change(
            FakeMachine.session("other").sessionData {
                put("parent", "s")
                put("archivedAt", 20)
            }
        )
        archiveFamilyTogether()
        val batch = pick("b", "s").batch(RowAction.ARCHIVE)
        assertEquals(2, batch.eligible)
        assertEquals("s", batch.targets.single().target.row.id)
        assertEquals("This also archives 1 subagent.", batch.warning)
        val result = submit(batch)
        assertEquals("2 sessions archived", result.text)
        assertEquals(archiveSession("s", true).params, fake.params("sessions.archive").single())
        undo(result)
        assertEquals(2, fake.params("sessions.archive").size)
        assertEquals(archiveSession("s", false).params, fake.params("sessions.archive").last())
        assertEquals(
            snoozeSession("b", UNTIL_WOKEN, checking = true).params,
            fake.params("sessions.snooze").single(),
        )
        assertEquals(30L, target().row.session.pinnedAt)
        assertEquals(20L, target("other").row.session.archivedAt)
        assertEquals(Section.SNOOZED, target("b").section)
        assertNull(selection.result)
    }

    @Test
    fun undoArchiveSkipsAChildThatWasAlreadyRestoredAndSnoozedAgain() = runTest {
        start(features = listOf(CHECKED_SESSION_ACTIONS))
        val until = inAnHour(System.currentTimeMillis())
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("snoozedUntil", until)
            }
        )
        archiveFamilyTogether()
        val last = submit(pick("s", "b").batch(RowAction.ARCHIVE))
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("snoozedUntil", until + 1)
            }
        )
        fake.sends("sessions.archive") {
            fake.change(FakeMachine.session("s"))
            null
        }
        undo(last)
        assertEquals("1 session restored, 1 skipped", selection.result?.text)
        assertTrue(fake.params("sessions.snooze").isEmpty())
        assertEquals(until + 1, target("b").row.session.snoozedUntil)
        assertEquals(Section.SESSIONS, target().section)
    }

    @Test
    fun evenAnUndoForOneRowStaysOnItsFirstConnection() = runTest {
        start()
        actions.choose(target(), RowAction.PIN)
        testScheduler.runCurrent()
        assertNotNull(actions.done)
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        actions.undo()
        testScheduler.runCurrent()
        assertEquals(listOf(pinSession("s", true).params), fake.params("sessions.pin"))
        assertNotNull(target().row.session.pinnedAt)
    }

    @Test
    fun aBusyChildBlocksRestoringItsArchiveGroupEvenAfterSelecting() = runTest {
        start()
        fake.change(FakeMachine.session("s").sessionData { put("archivedAt", 100) })
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("archivedAt", 100)
            }
        )
        val restore = pick("s").batch(RowAction.UNARCHIVE)
        val gate = fake.hold("sessions.rename")
        actions.choose(target("b"), RowAction.RENAME, "New name")
        testScheduler.runCurrent()
        assertTrue(actions.busy("b"))
        assertEquals(0, pick("s").batch(RowAction.UNARCHIVE).eligible)
        assertEquals(1, submit(restore).skipped)
        assertTrue(fake.params("sessions.archive").isEmpty())
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("archivedAt", 90)
            }
        )
        assertEquals(1, pick("s").batch(RowAction.UNARCHIVE).eligible)
        gate.complete(Unit)
        testScheduler.runCurrent()
    }

    @Test
    fun restoringAGroupStartsAtItsParentAndUndoLeavesANewChildAlone() = runTest {
        start()
        archiveFamilyTogether()
        fake.change(FakeMachine.session("s").sessionData { put("archivedAt", 100) })
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("archivedAt", 100)
            }
        )
        val first = submit(pick("b", "s").batch(RowAction.UNARCHIVE))
        assertEquals("2 sessions unarchived", first.text)
        assertEquals(archiveSession("s", false).params, fake.params("sessions.archive").single())
        assertEquals("This also archives 1 subagent.", first.warning)
        undo(first)
        assertEquals(archiveSession("s", true).params, fake.params("sessions.archive").last())
        assertEquals(Section.ARCHIVED, target("b").section)
        assertNull(selection.result)
        val second = submit(pick("s").batch(RowAction.UNARCHIVE))
        fake.change(FakeMachine.session("new").sessionData { put("parent", "s") })
        undo(second)
        assertEquals(3, fake.params("sessions.archive").size)
        assertEquals(1, selection.result?.skipped)
        assertEquals(Section.SESSIONS, target().section)
        assertEquals(Section.SESSIONS, target("new").section)
    }

    @Test
    fun undoIncludesTheChildThatWasOutsideTheLoadedArchivePage() = runTest {
        start()
        fake.change(FakeMachine.session("s").sessionData { put("archivedAt", 100) })
        archiveFamilyTogether("unloaded")
        assertNull(directory.session("unloaded"))
        val result = submit(pick("s").batch(RowAction.UNARCHIVE))
        assertEquals("1 session unarchived", result.text)
        assertEquals("This also archives 1 subagent.", result.warning)
        assertNull(target("unloaded").row.session.archivedAt)
        undo(result)
        assertEquals(
            listOf(archiveSession("s", false).params, archiveSession("s", true).params),
            fake.params("sessions.archive"),
        )
        assertEquals(Section.ARCHIVED, target("unloaded").section)
        assertNull(selection.result)
    }

    @Test
    fun undoRearchivesBothSiblingsWhenTheirParentIsNotLoaded() = runTest {
        start()
        for (id in listOf("s", "b")) {
            fake.change(
                FakeMachine.session(id).sessionData {
                    put("parent", "root")
                    put("archivedAt", 100)
                }
            )
        }
        val result = submit(pick("s", "b").batch(RowAction.UNARCHIVE))
        assertEquals("2 sessions unarchived", result.text)
        assertNull(directory.session("root"))
        assertEquals(Section.SESSIONS, target("s").section)
        assertEquals(Section.SESSIONS, target("b").section)
        undo(result)
        assertEquals(Section.ARCHIVED, target("s").section)
        assertEquals(Section.ARCHIVED, target("b").section)
        assertEquals(4, fake.params("sessions.archive").size)
        assertNull(selection.result)
    }

    @Test
    fun undoSkipsAParentWhenARestoredGrandchildHasAnUnloadedParent() = runTest {
        start()
        fake.archive("s")
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "middle")
                put("archivedAt", 10)
            }
        )
        val result = submit(pick("s").batch(RowAction.UNARCHIVE))
        val until = inAnHour(System.currentTimeMillis())
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "middle")
                put("snoozedUntil", until)
            }
        )
        assertNull(directory.session("middle"))
        undo(result)
        assertEquals(archiveSession("s", false).params, fake.params("sessions.archive").single())
        assertEquals(1, selection.result?.skipped)
        assertEquals(Section.SESSIONS, target().section)
        assertEquals(until, target("b").row.session.snoozedUntil)
    }

    @Test
    fun undoCannotRearchiveAnIndependentlyRestoredChild() = runTest {
        start()
        fake.change(
            FakeMachine.session("b").sessionData {
                put("parent", "s")
                put("archivedAt", 10)
            }
        )
        fake.archive("s")
        val result = submit(pick("s").batch(RowAction.UNARCHIVE))
        assertEquals(10L, target("b").row.session.archivedAt)
        fake.archive("b", false)
        undo(result)
        assertEquals(1, selection.result?.skipped)
        assertEquals(1, fake.params("sessions.archive").size)
        assertEquals(Section.SESSIONS, target("b").section)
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
        actions.choose(old, RowAction.SNOOZE, until = inAnHour(System.currentTimeMillis()))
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
            actions.choose(target(), action, "ok", inAnHour(System.currentTimeMillis()))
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
        actions.choose(target(), RowAction.SNOOZE, until = inAnHour(System.currentTimeMillis()))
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
