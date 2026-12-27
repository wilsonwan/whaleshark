package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.SessionState.DONE
import io.github.wilsonwan.whaleshark.protocol.SessionState.NEEDS_YOU
import io.github.wilsonwan.whaleshark.protocol.SessionState.WORKING
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationRunsTest {
    private val automation = "automation" to EntityData.Schedule(true, null, 0, null)

    private fun run(state: SessionState = DONE) =
        session(state).copy(schedule = "automation", unread = false)

    private fun titles(vararg items: Pair<String, EntityData>) =
        snapshot(*items).sessions().map { it.id }.toSet()

    private val sessions =
        arrayOf(
            "run" to run(),
            "helper" to session(DONE).copy(parent = "run"),
            "mine" to session(DONE),
            "offspring" to session(DONE).copy(startedBy = "run"),
        )

    @Test
    fun aRunAndItsSubagentsStandInNoListOfSessions() {
        assertEquals(setOf("mine", "offspring"), titles(automation, *sessions))
        val directory = snapshot(automation, *sessions)
        assertEquals(4, directory.sessions(all = true).size)
        assertEquals(2, directory.projectList(null).chosen.count)
        assertEquals(
            setOf("mine", "offspring"),
            directory.widgetSessions("m", 0).map { it.target.id }.toSet(),
        )
        assertEquals(
            setOf("mine", "offspring"),
            recentSessions(listOf("m" to directory), 9).map { it.id }.toSet(),
        )
        assertEquals(
            setOf("mine", "offspring"),
            directory.forTheList().entities.values.map { it.id }.toSet(),
        )
    }

    @Test
    fun oneThatIsKeptOrWhoseAutomationWasDeletedStandsInTheList() {
        val all = sessions.map { it.first }.toSet()
        assertEquals(all, titles(*sessions))
        assertEquals(
            all,
            titles(automation, "run" to run().copy(kept = true), *sessions.drop(1).toTypedArray()),
        )
    }

    @Test
    fun aRunThatWaitsComesBeforeOneThatWorks() {
        val works = "works" to run(WORKING)
        val asks = "asks" to session(NEEDS_YOU, kind = "approval").copy(parent = "works")
        val working = snapshot(automation, works, *sessions)
        assertEquals(RunState.WORKING, working.runsState())
        assertEquals(RunState.WORKING, working.runState("works"))
        assertNull(working.runState("run"))
        val waiting = snapshot(automation, works, asks, *sessions)
        assertEquals(RunState.NEEDS_YOU, waiting.runsState())
        assertEquals(RunState.NEEDS_YOU, waiting.runsState("automation"))
        assertNull(waiting.runsState("another"))
        assertNull(waiting.runsState("automation", excluding = "works"))
        val kept = snapshot(automation, "kept" to run(WORKING).copy(kept = true))
        assertNull(kept.runsState())
        assertEquals(RunState.WORKING, kept.runsState("automation"))
    }

    @Test
    fun aRunIsKeptWhereTheServerCanAndIsNotPinnedOrSnoozed() {
        fun choices(run: EntityData.Session, keeps: Boolean) =
            snapshot(automation, "run" to run).sessions(all = true).single().let {
                it.choices(Section.SESSIONS, keeps)
            }
        assertEquals(
            listOf(RowAction.RENAME, RowAction.UNREAD, RowAction.ARCHIVE),
            choices(run(), keeps = false),
        )
        assertEquals(RowAction.KEEP, choices(run(), keeps = true).first())
        val kept = choices(run().copy(kept = true), keeps = true)
        assertEquals(RowAction.RELEASE, kept.first())
        assertTrue(RowAction.PIN in kept)
    }
}
