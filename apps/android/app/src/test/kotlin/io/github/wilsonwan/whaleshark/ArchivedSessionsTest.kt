package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ArchivedSessionsTest {
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private val archives
        get() = machine.archives

    private val directory
        get() = fake.directory.snapshot.value

    private val rows
        get() = archives.rows(directory)

    private val calls
        get() = fake.params("sessions.archived")

    private fun archived(id: String, at: Int, title: String = id) =
        FakeMachine.session(id).sessionData {
            put("title", title)
            put("archivedAt", at)
            put("state", "done")
        }

    private suspend fun TestScope.start(entities: List<JsonObject>) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("active")) + entities,
            )
        fake.connect()
        machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow("p"),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
    }

    @Test
    fun deletingTheLastRowDoesNotLeaveAnotherPage() = runTest {
        start(listOf(archived("last", 1)))
        archives.open()
        testScheduler.runCurrent()
        assertEquals("last", rows.single().id)
        fake.change(
            buildJsonObject {
                put("kind", "machine")
                put("id", "m")
                putJsonObject("data") {
                    put("name", "Fake")
                    put("archivedSessions", 0)
                    put("deletedSession", "last")
                }
            }
        )
        testScheduler.runCurrent()
        assertTrue(rows.isEmpty())
        assertFalse(archives.more)
    }

    @Test
    fun pagesBoundBothStoresProtectSelectionAndReloadBothDirections() = runTest {
        start((1..551).map { archived("id$it", it) })
        archives.open()
        testScheduler.runCurrent()
        assertTrue(calls.single().isEmpty())
        assertEquals("id551", rows.first().id)
        assertEquals("id502", rows.last().id)
        machine.selected.value = "id530"
        testScheduler.runCurrent()
        repeat(9) {
            archives.viewport(rows.takeLast(4).map { it.id })
            archives.older()
            testScheduler.runCurrent()
        }
        assertEquals(500, rows.size)
        assertEquals(archivedSessions(ArchivePlace(502, "id502")).params, calls[1])
        val visible = rows.takeLast(4)
        archives.viewport(visible.map { it.id })
        fake.failNext("sessions.archived", "unknown_method", "later")
        archives.older()
        testScheduler.runCurrent()
        assertEquals("later", archives.failure)
        assertEquals(500, rows.size)
        archives.retry()
        testScheduler.runCurrent()
        assertEquals(calls[10], calls[11])
        assertTrue(rows.containsAll(visible))
        assertNotNull(directory.session("id530"))
        assertNull(directory.session("id551"))
        archives.older()
        testScheduler.runCurrent()
        assertEquals("id1", rows.last().id)
        assertFalse(archives.more)
        assertTrue(archives.newer)
        archives.viewport(rows.take(4).map { it.id })
        repeat(2) {
            archives.newer()
            testScheduler.runCurrent()
        }
        assertEquals("id551", rows.first().id)
        assertEquals(500, rows.distinctBy { it.id }.size)
        assertEquals(501, directory.sessions().size)
        assertTrue(archives.more)
        assertEquals("active", directory.home().recent.single().row.id)
    }

    @Test
    fun liveEventsAreBoundedAndKeepVisibleAndOpenRows() = runTest {
        start(listOf(archived("s", 1), archived("b", 1)))
        archives.open()
        testScheduler.runCurrent()
        machine.selected.value = "s"
        archives.viewport(listOf("b"))
        testScheduler.runCurrent()
        repeat(499) { fake.change(archived("new$it", it + 2)) }
        testScheduler.runCurrent()
        assertEquals(500, rows.size)
        assertNotNull(directory.session("s"))
        assertNotNull(directory.session("b"))
        assertNotNull(directory.session("active"))
        assertEquals("new498", rows.first().id)
        assertEquals(501, directory.sessions().size)
    }

    @Test
    fun emptyScanBudgetSearchReplacementAndClearing() = runTest {
        start((1..7).map { archived("id$it", it) })
        fake.archiveScan = 1
        val hold = fake.hold("sessions.archived")
        fake.failNext("sessions.archived", "unknown_method", "superseded")
        archives.open()
        testScheduler.runCurrent()
        archives.edit("old")
        archives.edit("🐋".repeat(200))
        archives.edit(archives.text + "!")
        assertEquals("🐋".repeat(200), archives.text)
        archives.edit("demo id1")
        testScheduler.runCurrent()
        assertEquals(1, calls.size)
        hold.complete(Unit)
        testScheduler.runCurrent()
        assertNull(archives.failure)
        assertEquals(6, calls.size)
        assertTrue(archives.paused)
        assertTrue(rows.isEmpty())
        assertEquals(archivedSessions(ArchivePlace(4, "id4"), "demo id1").params, calls.last())
        archives.older()
        testScheduler.runCurrent()
        assertEquals("id1", rows.single().id)
        assertFalse(archives.more)
        val held = fake.hold("sessions.archived")
        archives.edit("id2")
        testScheduler.runCurrent()
        archives.edit("\uFEFF  ")
        held.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(calls.last().isEmpty())
        assertEquals("id7", rows.single().id)
    }

    @Test
    fun liveRowsAreSortedAndSearchMembershipComesFromTheServer() = runTest {
        start(listOf(archived("a", 1), archived("c", 1), archived("b", 2)))
        val hold = fake.hold("sessions.archived")
        archives.open()
        testScheduler.runCurrent()
        fake.change(archived("a", 1, "renamed"))
        fake.archive("b", false)
        fake.change(archived("z", 3))
        hold.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf("z", "c", "a"), rows.map { it.id })
        assertEquals("renamed", rows.last().title)
        archives.edit("renamed")
        testScheduler.runCurrent()
        assertEquals("a", rows.single().id)
        val refresh = fake.hold("sessions.archived")
        fake.change(archived("d", 4))
        testScheduler.runCurrent()
        assertFalse(rows.any { it.id == "d" })
        fake.change(archived("a", 1, "other"))
        fake.change(archived("c", 1, "Renamed"))
        testScheduler.runCurrent()
        refresh.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("c", rows.single().id)
        assertEquals(4, calls.size)
    }

    @Test
    fun resetWhilePageAndLookupAreHeldUsesOnlyCurrentResults() = runTest {
        start(listOf(archived("s", 1)))
        val page = fake.hold("sessions.archived")
        val lookup = fake.hold("sessions.get")
        archives.open()
        machine.selected.value = "s"
        testScheduler.runCurrent()
        fake.directory.subscribe(null)
        fake.directory.subscribe(null)
        testScheduler.runCurrent()
        assertEquals(1, calls.size)
        assertEquals(1, fake.params("sessions.get").size)
        val next = fake.hold("sessions.archived")
        val get = fake.hold("sessions.get")
        page.complete(Unit)
        lookup.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, calls.size)
        assertEquals(2, fake.params("sessions.get").size)
        assertTrue(rows.isEmpty())
        assertNull(machine.composer)
        fake.change(archived("s", 1, "latest"))
        next.complete(Unit)
        get.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("latest", rows.single().title)
        assertEquals(1, fake.params("timeline.subscribe").size)
        fake.restart()
        testScheduler.runCurrent()
        assertEquals(3, calls.size)
        assertEquals("epoch-2", machine.composer!!.epoch)
    }

    @Test
    fun lookupFailureRetrySelectionAndMissingKeepDraftAndTimeline() = runTest {
        start(listOf(archived("s", 1), archived("b", 2)))
        machine.selected.value = "s"
        testScheduler.runCurrent()
        val composer = machine.composer!!
        composer.draft = Draft("saved")
        val timeline = machine.timeline.value
        fake.failNext("sessions.get", "unknown_method", "retry")
        fake.directory.subscribe(null)
        testScheduler.runCurrent()
        assertEquals("retry", archives.lookupFailure)
        assertNull(archives.missing)
        composer.send(machine.connection!!, composer.draft, "fake", SendAction.SEND)
        archives.retryLookup()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.send").isEmpty())
        assertSame(timeline, machine.timeline.value)
        assertEquals("saved", machine.composer!!.draft.text)
        val hold = fake.hold("sessions.get")
        fake.directory.subscribe(null)
        testScheduler.runCurrent()
        machine.selected.value = "b"
        testScheduler.runCurrent()
        hold.complete(Unit)
        testScheduler.runCurrent()
        assertNull(directory.session("s"))
        assertEquals("b", machine.composer!!.id)
        fake.removeSession("b")
        testScheduler.runCurrent()
        assertEquals("b", archives.missing)
        assertNull(machine.composer)
    }

    @Test
    fun sendRestoresOnlyWithRoomAndNeverCallsArchive() = runTest {
        start(List(1999) { FakeMachine.session("active$it") } + archived("s", 1))
        archives.open()
        testScheduler.runCurrent()
        machine.selected.value = "s"
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.get").isEmpty())
        assertFalse(rows.single().session.canCompact)
        val composer = machine.composer!!
        composer.draft = Draft("send me")
        fun send() = composer.send(machine.connection!!, composer.draft, "fake", SendAction.SEND)
        assertEquals(2000, directory.projectList(null).chosen.count)
        send()
        testScheduler.runCurrent()
        assertEquals("send me", composer.draft.text)
        assertTrue(composer.failure!!.contains("Fake machine refused"))
        assertEquals("s", rows.single().id)
        fake.archive("active")
        testScheduler.runCurrent()
        send()
        send()
        testScheduler.runCurrent()
        assertEquals("", composer.draft.text)
        assertEquals("active", rows.single().id)
        assertEquals(2000, directory.projectList(null).chosen.count)
        assertEquals(2, fake.params("sessions.send").size)
        assertTrue(fake.params("sessions.archive").isEmpty())
    }

    private suspend fun TestScope.loadWindow(count: Int, pages: Int = 10) {
        start((1..count).map { archived("id$it", it) })
        archives.open()
        testScheduler.runCurrent()
        repeat(pages - 1) {
            archives.viewport(rows.takeLast(4).map { it.id })
            archives.older()
            testScheduler.runCurrent()
        }
        archives.viewport(rows.takeLast(4).map { it.id })
        assertEquals(500, rows.size)
    }

    @Test
    fun loadNewerSkipsAnUnarchiveBeforeCollection() = runTest {
        loadWindow(600, 12)
        assertEquals("id500", rows.first().id)
        fake.holdDirectory = true
        fake.change(FakeMachine.session("id500"))
        fake.flushDirectory()
        assertNull((directory.session("id500")!!.data as EntityData.Session).archivedAt)
        archives.newer()
        testScheduler.runCurrent()
        assertEquals("id550", rows.first().id)
        assertFalse(rows.any { it.id == "id500" })
    }

    @Test
    fun liveInsertionLeavesTheEvictedRowReachableBehindVisibleRows() = runTest {
        loadWindow(500)
        val visible = rows.takeLast(4)
        fake.change(archived("id501", 501))
        testScheduler.runCurrent()
        assertEquals("id501", rows.first().id)
        assertTrue(rows.containsAll(visible))
        assertEquals(500, rows.size)
        archives.older()
        testScheduler.runCurrent()
        assertTrue(rows.any { it.id == "id5" })
        assertTrue(rows.containsAll(visible))
        assertEquals(500, rows.size)
        assertTrue(archives.newer)
    }

    @Test
    fun delayedPageCannotOverwriteARenameAfterEviction() = runTest {
        loadWindow(501)
        val page = fake.hold("sessions.archived")
        archives.older()
        testScheduler.runCurrent()
        fake.change(archived("id1", 1, "latest"))
        testScheduler.runCurrent()
        assertNull(directory.session("id1"))
        page.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("latest", rows.single { it.id == "id1" }.title)
        assertEquals(500, rows.size)
        assertFalse(archives.more)
    }

    @Test
    fun repeatedEvictionStopsAfterOneRefreshAndAllowsRetry() = runTest {
        loadWindow(501)
        val page = fake.hold("sessions.archived")
        val refresh = fake.hold("sessions.archived")
        archives.older()
        testScheduler.runCurrent()
        fake.change(archived("id1", 1, "first rename"))
        page.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(12, calls.size)
        assertNull(directory.session("id1"))
        fake.change(archived("id1", 1, "second rename"))
        refresh.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(12, calls.size)
        assertNotNull(archives.failure)
        assertNull(directory.session("id1"))
        archives.retry()
        testScheduler.runCurrent()
        assertEquals(13, calls.size)
        assertEquals(1, calls.takeLast(3).distinct().size)
        assertEquals("second rename", rows.last().title)
        assertNull(archives.failure)
    }

    @Test fun sendRefusalSurvivesRecoveryAfterReset() = checkRefusal(recoverFirst = true)

    @Test
    fun sendRefusalDuringLookupReachesTheRecoveredComposer() = checkRefusal(recoverFirst = false)

    private fun checkRefusal(recoverFirst: Boolean) = runTest {
        start(listOf(archived("s", 1)))
        machine.selected.value = "s"
        testScheduler.runCurrent()
        val controls = machine.composer!!
        controls.draft = Draft("keep this")
        val send = fake.hold("sessions.send")
        fake.failNext("sessions.send", "too_many_sessions", "No room")
        controls.send(machine.connection!!, controls.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        val lookup = fake.hold("sessions.get")
        fake.directory.subscribe(null)
        testScheduler.runCurrent()
        assertNull(machine.composer)
        if (recoverFirst) lookup.complete(Unit) else send.complete(Unit)
        testScheduler.runCurrent()
        if (recoverFirst) assertNotNull(machine.composer) else assertNull(machine.composer)
        if (recoverFirst) send.complete(Unit) else lookup.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("keep this", machine.composer!!.draft.text)
        assertEquals(1, fake.params("sessions.send").size)
        assertTrue(machine.composer!!.failure.orEmpty().contains("No room"))
    }

    @Test
    fun pageFailureBetweenResetAndObservationIsDiscarded() = runTest {
        start(listOf(archived("s", 1)))
        val browser = ArchivedSessions(machine)
        val page = fake.hold("sessions.archived")
        fake.failNext("sessions.archived", "unknown_method", "stale failure")
        browser.open()
        testScheduler.runCurrent()
        fake.directory.subscribe(null)
        page.complete(Unit)
        testScheduler.runCurrent()
        assertNull(browser.failure)
        assertEquals(1, calls.size)
        browser.observe()
        testScheduler.runCurrent()
        assertEquals("s", browser.rows(directory).single().id)
    }
}
