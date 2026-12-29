package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.ModeEnforcer
import io.github.wilsonwan.whaleshark.protocol.OfferedMode
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.StandIn
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MissionDraftTest {
    private val fake = MissionAgent("fake")

    private fun draft() =
        MissionDraft().apply {
            title = " New shop "
            goal = "People can order."
            folders = listOf("p")
        }

    private fun MissionDraft.field(agent: (String) -> Agent? = { READY }) =
        missionProblem(plan(fake, fake), before, agent = agent)?.field

    private companion object {
        val READY = agent(AgentState.READY)

        fun agent(state: AgentState, tools: Boolean? = null) =
            Agent("fake", "Fake", state, null, null, emptyList(), false, tools = tools)
    }

    @Test
    fun theFirstThingThatIsMissingIsNamed() {
        assertNull(draft().field())
        assertEquals("New shop", draft().plan(fake, fake).title)
        assertEquals(4, draft().plan(fake, fake).maxSessions)
        assertEquals(MissionField.TITLE, draft().apply { title = " " }.field())
        assertEquals(MissionField.GOAL, draft().apply { goal = "" }.field())
        assertEquals(MissionField.FOLDERS, draft().apply { folders = emptyList() }.field())
        assertEquals(
            MissionField.RULES,
            draft().apply { rules = "a".repeat(MissionLimits.RULES + 1) }.field(),
        )
    }

    @Test
    fun anAgentHasToBeAbleToDoTheWork() {
        assertEquals(MissionField.COORDINATOR, draft().field { null })
        assertEquals(
            MissionField.COORDINATOR,
            draft().field { agent(AgentState.READY, tools = false) },
        )
        assertTrue(
            missionProblem(draft().plan(fake, fake), null) { agent(AgentState.READY, false) }
                ?.message
                .orEmpty()
                .contains("manage parts and start sessions")
        )
        val worker = draft().apply { worker = MissionAgent("other") }
        assertEquals(MissionField.WORKER, worker.field { id -> READY.takeIf { id == "fake" } })
        assertTrue(MissionField.WORKER.folded)
        assertFalse(MissionField.FOLDERS.folded)
    }

    @Test
    fun aCoordinatorThatCannotAskNeedsAnExplicitChoice() {
        val offers = listOf(OfferedMode(PermissionMode.ACCEPT_EDITS, ModeEnforcer.AGENT))
        val agent = READY.copy(permissionModes = offers, tools = true)
        val plan = draft().plan(fake, fake)
        fun problem(mode: PermissionMode?) =
            missionProblem(plan.copy(mode = mode), null, "ask") { agent }
        assertEquals(MissionField.COORDINATOR, problem(null)?.field)
        assertEquals(MissionField.COORDINATOR, problem(PermissionMode.ASK)?.field)
        assertNull(problem(PermissionMode.ACCEPT_EDITS))
    }

    @Test
    fun eachNewProjectSettingCountsAsAChange() {
        val draft = MissionDraft()
        val original = draft.rules
        draft.showsMore = true
        assertFalse(draft.changed)
        draft.rules = "Ask before publishing."
        assertTrue(draft.changed)
        draft.rules = original
        assertFalse(draft.changed)
        assertTrue(MissionDraft().apply { folders = listOf("p") }.changed)
        assertTrue(MissionDraft().apply { coordinator = fake }.changed)
        assertTrue(MissionDraft().apply { worker = fake }.changed)
        assertTrue(MissionDraft().apply { mode = PermissionMode.ASK }.changed)
        assertTrue(MissionDraft().apply { maxSessions++ }.changed)
        assertTrue(MissionDraft().apply { endless = true }.changed)
    }

    @Test
    fun aChangeKeepsAnAgentThatIsGone() {
        val before = draft().plan(fake, fake)
        val change = MissionDraft(before)
        assertFalse(change.changed)
        change.goal = "People can order and pay."
        assertTrue(change.changed)
        assertNull(change.field { null })
        change.worker = MissionAgent("other")
        assertEquals(MissionField.WORKER, change.field { null })
    }

    private val cup = MissionLooks("\u2615\uFE0E", MissionColor.PINK)

    @Test
    fun aNameAloneIsEnoughWhereTheServerFillsInTheRest() {
        val draft = MissionDraft().apply { title = "Tea" }
        val plan = draft.plan(fake, fake)
        assertNull(missionProblem(plan, null, names = true) { READY })
        assertEquals(MissionField.GOAL, missionProblem(plan, null) { READY }?.field)
        assertEquals("", plan.goal)
        assertTrue(plan.folders.isEmpty())
        assertTrue(plan.endless)
        assertFalse(draft.apply { goal = "A good cup." }.plan(fake, fake).endless)
        assertTrue(draft.apply { endless = true }.plan(fake, fake).endless)
        val folder =
            MissionDraft().apply {
                title = "Tea"
                goal = "A good cup."
            }
        assertEquals(
            MissionField.FOLDERS,
            missionProblem(folder.plan(fake, fake), null) { READY }?.field,
        )
    }

    @Test
    fun theLookFollowsTheNameUntilThePersonChooses() {
        val draft = MissionDraft()
        draft.title = "Tea"
        assertEquals(cup, draft.looks)
        draft.title = "Te"
        assertEquals(MissionLooks(), draft.looks)
        draft.title = "Tea"
        assertEquals(cup.color, draft.plan(fake, fake).color)
        val rocket = missionLookFor("rocket").icon
        draft.choose(LookChange(icon = rocket))
        assertEquals(MissionLooks(rocket, MissionColor.PINK), draft.looks)
        draft.choose(LookChange(color = "green"))
        draft.title = "Garden"
        draft.title = ""
        assertEquals(MissionLooks(rocket, MissionColor.GREEN), draft.looks)
        assertTrue(draft.changed)
        draft.choose(LookChange("", ""))
        assertFalse(draft.changed)
        draft.title = "Tea"
        assertEquals(MissionLooks(), draft.looks)
    }

    private val standIn = setOf(StandIn.GOAL, StandIn.FOLDER)

    @Test
    fun aChangeKeepsWhatTheServerFilledInAndNeverShowsIt() {
        val before =
            draft()
                .plan(fake, fake)
                .copy(goal = "New shop", folders = listOf("private"), endless = true)
        val change = MissionDraft(before, standIn = standIn)
        assertEquals("", change.goal)
        assertTrue(change.folders.isEmpty())
        assertFalse(change.changed)
        assertNull(change.field())
        change.title = "Shop"
        assertEquals(before.copy(title = "Shop"), change.plan(fake, fake))
        assertEquals(MissionLooks(before.icon, before.color), change.looks)
        change.add("p")
        change.goal = "People can order."
        assertEquals(
            before.copy(
                title = "Shop",
                goal = "People can order.",
                folders = listOf("private", "p"),
                endless = false,
            ),
            change.plan(fake, fake),
        )
        change.goal = " "
        assertEquals("New shop", change.plan(fake, fake).goal)
        val given = MissionDraft(before).apply { goal = "" }
        assertEquals(MissionField.GOAL, given.field())
    }
}
