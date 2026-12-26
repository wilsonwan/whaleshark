package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class ProjectRemovalTest {
    private fun removal(
        sessions: Long = 0,
        running: Long = 0,
        terminals: Long = 0,
        automations: Long = 0,
        variables: Long = 0,
        worktrees: Long = 0,
        kept: KeptWorktrees = KeptWorktrees(0, emptyList()),
    ) = ProjectRemoval(sessions, running, terminals, automations, variables, worktrees, kept)

    @Test
    fun onlyNonZeroLinesAreListedInOneAndManyForms() {
        assertEquals(emptyList<RemovalLine>(), removal().lines())
        assertEquals(
            listOf(
                "12 sessions will be deleted, archived ones included",
                "1 running agent will be stopped",
                "2 open terminals will be closed",
                "1 automation will be removed",
                "3 saved variables will be deleted",
                "2 worktrees will be removed",
            ),
            removal(12, 1, 2, 1, 3, 2).lines().map { it.text },
        )
        assertEquals(
            listOf(
                "1 session will be deleted, archived ones included",
                "2 running agents will be stopped",
                "1 open terminal will be closed",
                "2 automations will be removed",
                "1 saved variable will be deleted",
                "1 worktree will be removed",
            ),
            removal(1, 2, 1, 2, 1, 1).lines().map { it.text },
        )
    }

    @Test
    fun keptWorktreesListTheirFoldersAndHowManyAreNotListed() {
        val one = KeptWorktrees(1, listOf(KeptWorktree("/w/fix", "fix")))
        assertEquals(
            listOf(
                RemovalLine(
                    "1 worktree will be kept on disk because it has unsaved work:",
                    listOf("/w/fix"),
                )
            ),
            removal(kept = one).lines(),
        )
        val many = KeptWorktrees(1053, List(50) { KeptWorktree("/w/$it", "b$it") })
        val line = removal(sessions = 1200, kept = many).lines().last()
        assertEquals(
            "1,053 worktrees will be kept on disk because they have unsaved work:",
            line.text,
        )
        assertEquals(51, line.folders.size)
        assertEquals("/w/0", line.folders.first())
        assertEquals("and 1,003 more", line.folders.last())
        assertEquals(
            "1,200 sessions will be deleted, archived ones included",
            removal(sessions = 1200).lines().single().text,
        )
    }

    @Test
    fun countsThatChangeNeedAnotherClickAndAnOpenSessionLeavesWithItsProject() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features += PROJECT_REMOVAL_COUNT
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
        val connection = checkNotNull(machine.connection)
        val projects = machine.projects
        machine.selected.value = "s"
        projects.open("p", fake.epoch)
        projects.askRemoval("p")
        testScheduler.runCurrent()
        val dialog = checkNotNull(projects.removal)
        assertEquals(removal(sessions = 1), dialog.shown)
        assertFalse(dialog.changed)

        fake.change(FakeMachine.session("t"))
        testScheduler.runCurrent()
        assertEquals(2L, dialog.shown?.sessions)
        assertTrue(dialog.changed)

        fake.removalTerminals = 1
        projects.count(dialog, connection, remove = true)
        testScheduler.runCurrent()
        assertEquals(1L, dialog.shown?.terminals)
        assertTrue(fake.params("projects.remove").isEmpty())

        val preview = fake.hold("projects.removal")
        projects.count(dialog, connection, remove = true)
        testScheduler.runCurrent()
        fake.change(FakeMachine.session("u"))
        testScheduler.runCurrent()
        preview.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(fake.params("projects.remove").isEmpty())
        assertEquals(3L, dialog.shown?.sessions)

        val finalCount = fake.hold("projects.removal")
        val gate = fake.hold("projects.remove")
        projects.count(dialog, connection, remove = true)
        testScheduler.runCurrent()
        fake.change(FakeMachine.session("u"))
        testScheduler.runCurrent()
        fake.holdDirectory = true
        finalCount.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(3), fake.params("projects.remove").single()["sessions"])
        assertTrue(dialog.removing)
        projects.closeRemoval()
        assertEquals(dialog, projects.removal)
        fake.flushDirectory()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(dialog.removing)
        assertEquals(1, fake.params("projects.remove").size)
        assertNull(projects.removal)
        assertNull(projects.editor)
        val directory = fake.directory.snapshot.value
        assertNull(directory.project("p"))
        assertTrue(directory.entities.keys.none { it.kind == "session" })
        assertEquals(RemovedSession("s", "Demo"), machine.removedWithProject)
        machine.cancel()
    }

    @Test
    fun aProjectAlreadyGoneClosesTheDialog() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
        val projects = machine.projects
        projects.open("p", fake.epoch)
        fake.failNext("projects.removal", "not_found", "gone")
        projects.askRemoval("p")
        testScheduler.runCurrent()
        assertNull(projects.removal)
        machine.cancel()
    }
}
