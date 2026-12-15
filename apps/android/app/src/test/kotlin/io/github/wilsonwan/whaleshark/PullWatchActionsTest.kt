package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun linkedRow(
    id: String = "s",
    number: Long = 42,
    state: String = "draft",
    watch: JsonElement? = JsonNull,
    title: String = "",
) =
    FakeMachine.session(id).sessionData {
        put("title", title)
        putJsonObject("pullRequest") {
            put("number", number)
            put("state", state)
            put("checks", "none")
            put("failed", 0)
            put("pending", 0)
            if (watch != null) put("watch", watch)
        }
    }

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PullWatchActionsTest {
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private val repository = ForgeRepository("github", "one", "repo")
    private val method = "pullRequests.watch"
    private val actions
        get() = machine.watching

    private var active = true
    private var refreshes = 0

    private suspend fun TestScope.start(fixed: Boolean = false, timed: Boolean = false) {
        fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), linkedRow(), linkedRow("b")))
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        val link =
            if (fixed)
                object : MachineLink by fake {
                    override val state = MutableStateFlow(fake.state.value)
                }
            else fake
        machine =
            MachineSessions(
                link,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                if (timed) StandardTestDispatcher(testScheduler) else worker,
            )
        testScheduler.runCurrent()
    }

    private fun target(id: String = "s"): WatchTarget {
        val snapshot = fake.directory.snapshot.value
        return WatchTarget(
            machine,
            snapshot.sessions().single { it.id == id },
            machine.connection!!,
            snapshot.cursor!!.epoch,
        )
    }

    private fun change(t: WatchTarget = target()) =
        actions.change(t, repository, actions.position(t.row, repository), { active }) {
            refreshes++
        }

    private fun retired(fixed: Boolean = false, replace: suspend () -> Unit) = runTest {
        start(fixed)
        worker.paused = true
        change()
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        val replacement = launch { replace() }
        testScheduler.runCurrent()
        worker.resume()
        replacement.join()
        testScheduler.advanceTimeBy(351)
        assertTrue(fake.params(method).isEmpty())
        assertFalse(actions.busy("s"))
    }

    @Test
    fun selectionRoundTripBeforeDispatch() = retired {
        machine.selected.value = "b"
        machine.selected.value = null
    }

    @Test
    fun filterRoundTripBeforeDispatch() = retired {
        machine.project.value = "p"
        machine.project.value = null
    }

    @Test
    fun selectionRoundTripDuringWrite() = runTest {
        start()
        val gate = fake.hold(method)
        change()
        testScheduler.runCurrent()
        assertEquals(1, fake.params(method).size)
        machine.selected.value = "b"
        machine.selected.value = null
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(actions.rowWatch(target().row))
    }

    @Test
    fun equalConnectionIsNotTheCapturedConnection() = runTest {
        start()
        val t = target()
        assertFalse(WatchTarget(machine, t.row, t.connection.copy(), t.epoch).current())
    }

    @Test
    fun differentEpochWithSameRowIsStale() = runTest {
        start()
        val t = target()
        assertFalse(WatchTarget(machine, t.row, t.connection, "other").current())
    }

    @Test
    fun unknownPositionCannotDispatch() = runTest {
        start()
        val unknown = WatchSummary("future", null, null, 0)
        fake.change(
            linkedRow(
                watch =
                    buildJsonObject {
                        put("state", "future")
                        put("wakes", 0)
                    }
            )
        )
        testScheduler.runCurrent()
        actions.change(target(), repository, unknown, { true }) {}
        assertFalse(actions.busy("s"))
        testScheduler.runCurrent()
        assertTrue(fake.params(method).isEmpty())
    }

    @Test
    fun changedPositionCannotDispatch() = runTest {
        start()
        actions.change(target("b"), repository, WatchSummary("on", null, null, 0), { true }) {}
        assertFalse(actions.busy("b"))
        testScheduler.runCurrent()
        assertTrue(fake.params(method).isEmpty())
    }

    @Test
    fun pendingSurvivesRefreshAndChangedSummary() = runTest {
        start()
        val gate = fake.hold(method)
        change()
        testScheduler.advanceTimeBy(351)
        fake.directory.refresh()
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        fake.change(linkedRow(watch = fake.forge.example(method).getValue("watch")))
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        change()
        testScheduler.runCurrent()
        assertEquals(1, fake.params(method).size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(actions.busy("s"))
    }

    @Test
    fun unchangedRefreshKeepsReturnedWatch() = runTest {
        start()
        change()
        testScheduler.runCurrent()
        val before = fake.directory.snapshot.value
        fake.directory.refresh()
        testScheduler.runCurrent()
        assertEquals(before.cursor, fake.directory.snapshot.value.cursor)
        assertEquals(before.session("s"), fake.directory.snapshot.value.session("s"))
        assertTrue(actions.rowWatch(target().row).checked)
    }

    @Test
    fun successfulRetryClearsRefusal() = runTest {
        start()
        fake.failNext(method, "limit_reached", "Full.")
        change()
        testScheduler.advanceTimeBy(351)
        assertNotNull(actions.failure)
        change()
        testScheduler.runCurrent()
        assertTrue(actions.rowWatch(target().row).checked)
        assertNull(actions.failure)
    }

    @Test
    fun refusalRefreshesAfterDirectoryChange() = runTest {
        start()
        for (code in listOf("forge_conflict", "pull_request_closed")) {
            val gate = fake.hold(method)
            fake.failNext(method, code, "Changed.")
            change()
            testScheduler.advanceTimeBy(351)
            fake.change(linkedRow(title = code))
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(fake.params(method).size, refreshes)
        }
        assertEquals(2, refreshes)
    }

    @Test
    fun workerRechecksSessionRevision() = retired {
        val snapshot = fake.directory.snapshot.value
        val row = snapshot.session("s")!!
        assertTrue(
            fake.directory.mergeSessions(
                fake.epoch,
                snapshot.reset,
                listOf(row.copy(seq = row.seq + 1)),
            )
        )
    }

    @Test
    fun confirmedRepositorySupersedesSameNumber() = runTest {
        start()
        val t = target()
        val reading = PullWatching.get.result(fake.forge.example("pullRequests.get"))
        actions.acceptReading(t, reading.copy(watch = null))
        change(t)
        testScheduler.runCurrent()
        assertFalse(actions.busy("s"))
        assertTrue(fake.params(method).isEmpty())
    }

    @Test
    fun queuedWriteOwnsSessionUntilWorkerReturns() = runTest {
        start()
        worker.paused = true
        change()
        testScheduler.advanceTimeBy(351)
        fake.directory.refresh()
        testScheduler.runCurrent()
        assertTrue(actions.busy("s"))
        change()
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(1, fake.params(method).size)
        assertTrue(actions.rowWatch(target().row).checked)
    }

    @Test fun foreground() = retired { active = false }

    @Test fun projectFilter() = retired { machine.project.value = "p" }

    @Test fun selectedSession() = retired { machine.selected.value = "b" }

    @Test fun removedProject() = retired { fake.removeProject("p") }

    @Test fun removedSession() = retired { fake.removeSession("s") }

    @Test fun archived() = retired { fake.archive("s") }

    @Test
    fun connection() = retired {
        fake.drop()
        fake.connect()
    }

    @Test fun epoch() = retired(true) { fake.restart() }

    @Test
    fun relinkAndBack() = retired {
        fake.change(linkedRow(number = 12))
        fake.change(linkedRow())
    }

    @Test
    fun sameIdOnAnotherMachineCannotUseTarget() = runTest {
        start()
        val first = target()
        val other = fake
        start()
        change(first)
        assertFalse(actions.busy("s"))
        testScheduler.runCurrent()
        assertTrue(other.params(method).isEmpty())
        assertTrue(fake.params(method).isEmpty())
    }

    @Test
    fun menuRequiresStoredLinkAndMatchingState() = runTest {
        start()
        val target = target()
        val reading = PullWatching.get.result(fake.forge.example("pullRequests.get"))
        val linked = reading.pullRequest!!
        assertTrue(target.matches(reading))
        assertFalse(target.matches(reading.copy(pullRequest = null)))
        assertFalse(target.matches(reading.copy(linkedRepository = null)))
        assertFalse(target.matches(reading.copy(supportsWatch = false)))
        assertFalse(target.matches(reading.copy(pullRequest = linked.copy(number = 12))))
        assertFalse(target.matches(reading.copy(pullRequest = linked.copy(state = "closed"))))
        actions.acceptReading(target, reading)
        assertTrue(actions.rowWatch(target.row).checked)
        fake.change(linkedRow(number = 12))
        testScheduler.runCurrent()
        actions.acceptReading(target, reading)
        assertNull(actions.rowWatch(target.row))
    }

    @Test
    fun immediateOppositeAndNoOp() = runTest {
        start()
        change()
        testScheduler.runCurrent()
        change()
        testScheduler.runCurrent()
        assertEquals(1, fake.params(method).size)
        assertTrue(actions.position(target().row, repository).checked)
        assertNull(actions.position(target().row, repository.copy(owner = "two")))
        testScheduler.advanceTimeBy(351)
        fake.forge.enqueue(method, fake.forge.example(method))
        change()
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(false), fake.params(method).last()["on"])
        assertTrue(actions.position(target().row, repository).checked)
        testScheduler.advanceTimeBy(351)
        change()
        testScheduler.runCurrent()
        assertNull(actions.position(target().row, repository))
    }

    @Test
    fun newerDirectoryAndIndependentSession() = runTest {
        start()
        val gate = fake.hold(method)
        change()
        change()
        change(target("b"))
        testScheduler.runCurrent()
        assertEquals(2, fake.params(method).size)
        val stopped = fake.forge.example(method, 5).getValue("watch")
        fake.change(linkedRow(watch = stopped))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("stopped", actions.position(target().row, repository)?.state)
        assertTrue(actions.position(target("b").row, repository).checked)
    }

    @Test
    fun refusalAfterLeavingAndConflictRefreshOnlyForCurrentScreen() = runTest {
        start()
        val codes =
            listOf(
                "limit_reached",
                "session_archived",
                "not_found",
                "unknown_method",
                "pull_request_closed",
                "forge_conflict",
            )
        for ((index, code) in codes.withIndex()) {
            fake.failNext(method, code, "bad\n" + "x".repeat(400))
            val gate = fake.hold(method)
            change()
            testScheduler.runCurrent()
            active = index != 0
            gate.complete(Unit)
            testScheduler.advanceTimeBy(351)
            active = true
            val error = actions.failure!!
            assertTrue(error.startsWith("Could not change watching for #42. bad"))
            assertFalse(error.contains('\n'))
            assertEquals(code == "unknown_method", error.endsWith(" Update the server."))
            assertEquals(
                300,
                error.substringAfter("#42. ").removeSuffix(" Update the server.").length,
            )
            assertEquals(index + 1, fake.params(method).size)
            assertEquals((index - 3).coerceAtLeast(0), refreshes)
            assertNull(actions.position(target().row, repository))
            actions.dismiss()
        }
    }

    @Test
    fun lateSuccessCannotMoveAnotherScreen() = runTest {
        start()
        val gate = fake.hold(method)
        change()
        testScheduler.runCurrent()
        active = false
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(actions.position(target().row, repository))
    }

    @Test
    fun timedOutAndLostRepliesAreNeverReplayed() = runTest {
        start(timed = true)
        val gate = fake.hold(method)
        change()
        testScheduler.advanceTimeBy(44999)
        assertTrue(actions.busy("s"))
        assertNull(actions.failure)
        testScheduler.advanceTimeBy(2)
        assertTrue(actions.failure!!.contains("outcome is unknown"))
        actions.dismiss()
        gate.complete(Unit)
        testScheduler.runCurrent()
        val lost = fake.hold(method)
        change()
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        assertTrue(actions.failure!!.contains("outcome is unknown"))
        fake.connect()
        lost.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, fake.params(method).size)
    }

    @Test
    fun statesReasonsAndClock() {
        fun watch(state: String, reason: String? = null, wakes: Long = 0) =
            WatchSummary(state, reason, 300, wakes)
        fun check(value: WatchSummary, text: String, on: Boolean = true) {
            assertEquals(text, value.description("Studio") { "14:05" })
            assertEquals(on, value.checked)
        }
        check(watch("on"), "Watching.")
        check(watch("on", wakes = 1), "Watching. Woken once.")
        for (n in 2L..5) check(watch("on", wakes = n), "Watching. Woken $n times in a row.")
        val rate = watch("paused", "rate-limited")
        check(rate, "Paused: GitHub's rate limit is used up until 14:05.")
        assertEquals(
            "Paused: GitHub's rate limit is used up until 2:05 PM.",
            rate.description("Studio") {
                assertEquals(300L, it)
                "2:05 PM"
            },
        )
        check(watch("paused", "signed-out"), "Paused: gh is not signed in on Studio.")
        check(
            watch("paused", "unavailable"),
            "Paused: the pull request could not be checked. Trying again.",
        )
        check(
            watch("stopped", "five-wakes"),
            "Stopped after five wakes in a row did not fix it.",
            false,
        )
        for (reason in listOf("merged", "closed")) check(
            watch("stopped", reason),
            "Stopped: $reason.",
            false,
        )
        val unknown = "Watching is in a state this app does not know."
        for (state in listOf("on", "paused", "stopped", "later")) {
            val value = watch(state, "other")
            check(value, unknown, state == "on" || state == "paused")
            assertEquals(state != "later", value.known)
        }
    }
}
