package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.markUnread
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment

class ReadMarksTest : ConversationFixture() {
    private fun TestScope.marks(machine: FakeMachine, vararg expected: Long) {
        settle()
        assertEquals(
            expected.toList(),
            machine.params("sessions.markRead").map { it.getValue("seq").jsonPrimitive.long },
        )
    }

    private suspend fun FakeMachine.manual() {
        call("sessions.markUnread", markUnread("s").params)
    }

    private suspend fun TestScope.openFromList(): FakeMachine {
        val app = compose.activity.application as ScriptedApp
        await(hasTestTag("add"))
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.manual()
        app.sessions = { _, project ->
            MachineSessions(
                    fake,
                    "office",
                    backgroundScope,
                    project,
                    StandardTestDispatcher(testScheduler),
                )
                .also { sessions = it }
        }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("search"))
        await(hasTestTag("session-s"))
        compose.onNodeWithTag("session-s").performClick()
        settle()
        await(hasText("No messages yet."))
        assertEquals(
            listOf(buildJsonObject { put("session", "s") }),
            fake.params("sessions.markRead"),
        )
        return fake
    }

    @Test
    fun openingIsExplicitAndRotationAndArchiveKeepTheSelection() = runTest {
        val fake = openFromList()
        fake.manual()
        settle()
        settle()
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        settle()
        await(hasTestTag("session-s"))
        compose.onNodeWithTag("session-s").assertIsSelected()
        assertEquals(1, fake.params("sessions.markRead").count { "seq" !in it })
        assertTrue(fake.directory.snapshot.value.sessions().single().session.unread)
        fake.archive("s")
        settle()
        compose.awaitNodes(hasTestTag("session-s"), 0)
        await(hasText("No messages yet."))
    }

    @Test
    fun displayedRevisionAndJoinedReplyCoalesceWithoutClearingManualUnread() = runTest {
        val machine = open(1)
        await(hasText("message 1"))
        val gate = machine.hold("sessions.markRead")
        machine.manual()
        settle()
        marks(machine, 1)
        machine.publish("s", row(1, 2))
        settle()
        await(hasText("message 2"))
        fun part(seq: Int, body: String) =
            row(seq).changed {
                put("kind", "agent")
                put("author", "Agent")
                put("model", JsonNull)
                put("streaming", false)
                put("text", body)
            }
        machine.publish("s", part(3, "first "))
        settle()
        await(hasText("first", substring = true))
        machine.publish("s", part(4, "second"))
        settle()
        await(hasText("first second"))
        marks(machine, 1)
        gate.complete(Unit)
        marks(machine, 1, 4)
        assertTrue(machine.directory.snapshot.value.sessions().single().session.unread)
        machine.publish("s", part(4, "last").changed { put("rev", 5) })
        settle()
        await(hasText("first last"))
        marks(machine, 1, 4, 5)
        machine.change(FakeMachine.project(name = "Other"))
        marks(machine, 1, 4, 5)
    }

    @Test
    fun noCursorThenHiddenThenLatestInForeground() = runTest {
        lateinit var gate: CompletableDeferred<Unit>
        val machine =
            open(1) {
                gate = hold("timeline.subscribe")
                manual()
            }
        await(hasTestTag("timeline-loading"))
        marks(machine)
        visible.value = false
        compose.awaitNodes(hasTestTag("conversation"), 0)
        gate.complete(Unit)
        marks(machine)
        visible.value = true
        await(hasText("message 1"))
        marks(machine, 1)
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        machine.publish("s", row(2))
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.markRead").size)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        await(hasText("message 2"))
        marks(machine, 1, 2)
    }

    @Test
    fun backReadingAndDetachedHistoryWaitForLatest() = runTest {
        val machine = open(1050)
        await(hasText("message 1050"))
        timeline.performScrollToKey("u1010")
        await(hasTestTag("jump-latest"))
        machine.manual()
        settle()
        marks(machine)
        val store = sessions.timeline.value!!
        repeat(20) {
            store.loadOlder()
            testScheduler.runCurrent()
        }
        assertTrue(store.snapshot.value.detached)
        val hide =
            sessions.reads.show(store, store.snapshot.value.cursor!!, sessions.connection!!) {
                true
            }
        marks(machine)
        hide()
        await(hasContentDescription("Jump to latest"))
        machine.publish("s", row(1051))
        marks(machine)
        compose.onNodeWithContentDescription("Jump to latest").performClick()
        settle()
        await(hasText("message 1051"))
        marks(machine, 1051)
    }

    @Test
    fun reconnectRetriesTheVisibleReplyWhenTheReadNeverArrived() = runTest {
        val machine = open(0)
        await(hasText("No messages yet."))
        machine.stall("sessions.markRead")
        machine.play("s", Turn.REPLY)
        settle()
        await(hasText("Hello world"))
        marks(machine, 2)
        val cursor = sessions.timeline.value!!.snapshot.value.cursor
        assertTrue(machine.directory.snapshot.value.sessions().single().session.unread)
        machine.drop()
        settle()
        machine.connect()
        settle()
        marks(machine, 2, 2)
        assertEquals(cursor, sessions.timeline.value!!.snapshot.value.cursor)
        assertFalse(machine.directory.snapshot.value.sessions().single().session.unread)
    }

    @Test
    fun unsupportedReadIsSilentUntilNewActivity() = runTest {
        val machine = open(1)
        await(hasText("message 1"))
        machine.stall("sessions.markRead")
        machine.manual()
        marks(machine, 1)
        machine.drop()
        settle()
        machine.failNext("sessions.markRead", "unknown_method", "Old server")
        machine.connect()
        settle()
        marks(machine, 1, 1)
        machine.drop()
        settle()
        machine.connect()
        settle()
        marks(machine, 1, 1)
        assertNull(sessions.rowActions.failure)
        machine.play("s", Turn.REPLY)
        settle()
        await(hasText("Hello world"))
        marks(machine, 1, 1, 3)
    }

    @Test
    fun aSnoozeThatEndsInViewIsSeenWhereverTheTimelineStands() = runTest {
        val machine = open(1050)
        await(hasText("message 1050"))
        marks(machine)
        suspend fun wake(at: Long) {
            machine.change(FakeMachine.session("s").sessionData { put("snoozedUntil", at) })
            settle()
            machine.change(
                FakeMachine.session("s").sessionData {
                    put("unread", true)
                    put("wokeAt", at)
                }
            )
            settle()
            settle()
        }
        wake(1_000)
        marks(machine, 1050)
        assertFalse(machine.directory.snapshot.value.sessions().single().session.unread)
        timeline.performScrollToKey("u1010")
        await(hasTestTag("jump-latest"))
        wake(2_000)
        marks(machine, 1050, 1050)
        visible.value = false
        compose.awaitNodes(hasTestTag("conversation"), 0)
        wake(3_000)
        marks(machine, 1050, 1050)
        assertTrue(machine.directory.snapshot.value.sessions().single().session.back)
    }

    @Test
    fun wideRowDialogsDeferReadsUntilDismissal() = runTest {
        val fake = openFromList()
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        settle()
        await(hasTestTag("session-s"))
        for ((index, action) in listOf("Rename", "Snooze", null).withIndex()) {
            compose.more("s")
            if (action != null) text(action).performClick()
            await(hasTestTag(if (action == null) "menu-Details" else "menu-back"))
            fake.play("s", Turn.REPLY)
            settle()
            settle()
            assertEquals(index + 1, fake.params("sessions.markRead").size)
            compose.dismissSheet()
            settle()
            settle()
            assertEquals(
                JsonPrimitive(2 * (index + 1)),
                fake.params("sessions.markRead").last()["seq"],
            )
        }
    }
}
