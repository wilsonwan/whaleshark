package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun capable(id: String = "fake", vararg capabilities: String) =
    agentEntry(id, modes = listOf("ask", "full-access")).changed {
        putJsonObject("capabilities") {
            for (capability in capabilities) put(capability, true)
            put("future", "ignored")
        }
    }

internal fun model(id: String, vararg levels: String, default: Boolean = false) = buildJsonObject {
    put("id", id)
    put("name", "Name $id")
    put("description", JsonNull)
    put("default", default)
    put("defaultThinkingLevel", JsonNull)
    putJsonArray("thinkingLevels") {
        for (level in levels) addJsonObject {
            put("id", level)
            put("name", "Think $level")
        }
    }
}

internal fun listing(vararg models: JsonObject) = buildJsonObject {
    put("models", JsonArray(models.toList()))
}

internal val fullList =
    listing(model("a", "low", "high", default = true), model("b", "high"), model("c"))

internal fun conversation(agent: String = "fake", state: String = "done") =
    FakeMachine.session("s", agent = agent).sessionData {
        put("model", "a")
        put("thinkingLevel", "high")
        put("state", state)
    }

class ModelStateTest {
    private lateinit var fake: FakeMachine
    private lateinit var owner: MachineSessions
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private val controls
        get() = checkNotNull(owner.composer)

    private val connection
        get() = checkNotNull(owner.connection)

    private val session
        get() = checkNotNull(controls.live(connection))

    private val form
        get() = owner.newSession

    private val choices
        get() = fake.directory.snapshot.value.let { form.choices(it, it.sessionList(null)) }

    private suspend fun TestScope.open(setup: FakeMachine.() -> Unit = {}) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), conversation(), FakeMachine.session("other")),
                agents =
                    catalogue(
                        capable("fake", "models", "compact"),
                        capable("next", "models", "compact"),
                        agentEntry("none"),
                    ),
            )
        fake.models["fake"] = fullList
        fake.models["next"] = listing(model("d"))
        fake.setup()
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        owner = MachineSessions(fake, "office", backgroundScope, MutableStateFlow(null), worker)
        owner.selected.value = "s"
        testScheduler.runCurrent()
    }

    private fun TestScope.openForm() {
        form.open(null)
        testScheduler.runCurrent()
        form.edit("first")
    }

    private fun choose(value: ModelChoice) =
        form.chooseModel(connection, "fake", choices.choice, value)

    @Test
    fun sharedReadsAreScopedToTheCurrentConnectionAndAgent() = runTest {
        open { failNext("agents.models", "timed_out", "list failed") }
        val failure = owner.models.current(connection, "fake") as SessionResult.Failure
        assertEquals("list failed", failure.message)
        val held = fake.hold("agents.models")
        repeat(2) { owner.models.retry(connection, "fake") }
        testScheduler.runCurrent()
        openForm()
        assertEquals(2, fake.params("agents.models").size)
        assertNull(owner.models.offered(connection, "fake"))
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(
            listOf("a", "b", "c"),
            owner.models.offered(connection, "fake")!!.map { it.id },
        )
        val previous = connection
        val wait = fake.hold("agents.models")
        form.chooseAgent("next")
        testScheduler.runCurrent()
        form.chooseAgent("none")
        wait.complete(Unit)
        testScheduler.runCurrent()
        assertNull(owner.models.current(connection, "next"))
        assertEquals(3, fake.params("agents.models").size)
        fake.drop()
        testScheduler.runCurrent()
        assertNull(owner.models.current(previous, "fake"))
        fake.models["fake"] = listing()
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(owner.models.offered(connection, "fake")!!.isEmpty())
        assertNull(owner.models.current(previous, "fake"))
        assertEquals(4, fake.params("agents.models").size)
        fake.agents = catalogue(agentEntry("none"))
        owner.agents.refresh(connection)
        testScheduler.runCurrent()
        assertNull(owner.models.current(connection, "fake"))
        controls.compact(connection, "fake")
        controls.changeModel(connection, session, ModelChoice())
        testScheduler.runCurrent()
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun aLateListForAnotherSessionCannotSupplyTheNewOne() = runTest {
        lateinit var held: kotlinx.coroutines.CompletableDeferred<Unit>
        open { held = hold("agents.models") }
        fake.models["fake"] = listing(model("fresh"))
        owner.selected.value = "other"
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.models").size)
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("fresh", owner.models.offered(connection, "fake")!!.single().id)
        assertEquals(2, fake.params("agents.models").size)
        fake.change(FakeMachine.session("other", agent = "next"))
        testScheduler.runCurrent()
        assertEquals("d", owner.models.offered(connection, "next")!!.single().id)
        assertNull(owner.models.offered(connection, "fake"))
    }

    @Test
    fun aReturnToTheSameAgentWaitsOutTheAbandonedRead() = runTest {
        lateinit var held: kotlinx.coroutines.CompletableDeferred<Unit>
        open { held = hold("agents.models") }
        fake.change(conversation("next"))
        testScheduler.runCurrent()
        fake.models["fake"] = listing(model("new"))
        fake.change(conversation())
        testScheduler.runCurrent()
        assertNull(owner.models.offered(connection, "fake"))
        assertEquals(2, fake.params("agents.models").size)
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(3, fake.params("agents.models").size)
        assertEquals("new", owner.models.offered(connection, "fake")!!.single().id)
    }

    @Test
    fun modelAndCompactCheckEligibilityOnBothSidesOfDispatch() = runTest {
        open()
        for (change in
            listOf("session", "agent", "connection", "epoch", "choices", "state", "agents")) {
            val old = controls
            val shown = session
            worker.paused = true
            repeat(2) {
                if (change != "state") old.changeModel(connection, shown, ModelChoice("b", "high"))
                if (change != "choices") old.compact(connection, "fake")
            }
            testScheduler.runCurrent()
            assertEquals(change != "state", old.busy(Operation.MODEL))
            assertEquals(change != "choices", old.busy(Operation.COMPACT))
            when (change) {
                "session" -> owner.selected.value = "other"
                "agent" -> launch { fake.change(conversation("next")) }
                "choices" ->
                    launch {
                        fake.change(conversation().sessionData { put("thinkingLevel", "low") })
                    }
                "state" -> launch { fake.change(conversation(state = "working")) }
                "connection" -> {
                    fake.drop()
                    fake.connect()
                }
                "epoch" -> fake.restart()
                "agents" -> owner.agents.refresh(connection)
            }
            testScheduler.runCurrent()
            worker.resume()
            testScheduler.runCurrent()
            assertFalse(old.busy(Operation.MODEL))
            assertFalse(old.busy(Operation.COMPACT))
            assertTrue(change, fake.calls.none { it.method.startsWith("sessions.") })
            fake.change(conversation())
            owner.selected.value = "s"
            testScheduler.runCurrent()
        }
        for (value in
            listOf(
                ModelChoice(null, "low"),
                ModelChoice("absent"),
                ModelChoice("b", "low"),
            )) controls.changeModel(connection, session, value)
        controls.changeModel(connection, session.copy(model = "gone"), ModelChoice())
        controls.compact(connection, "next")
        testScheduler.runCurrent()
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun compactAndSwitchReplyIndependentlyAndALostWriteIsNeverRepeated() = runTest {
        open()
        val switching = fake.hold("sessions.setModel")
        val compacting = fake.hold("sessions.compact")
        repeat(2) {
            controls.changeModel(connection, session, ModelChoice("b", "high"))
            controls.compact(connection, "fake")
        }
        testScheduler.runCurrent()
        assertTrue(controls.busy(Operation.MODEL))
        assertTrue(controls.busy(Operation.COMPACT))
        assertEquals(SessionState.WORKING, session.state)
        assertTrue(owner.timeline.value!!.snapshot.value.items.isEmpty())
        controls.stop(connection, null)
        controls.switch(connection, PermissionMode.FULL_ACCESS)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.stop").size)
        assertEquals(1, fake.params("sessions.setMode").size)
        switching.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(controls.busy(Operation.MODEL))
        assertTrue(controls.busy(Operation.COMPACT))
        fake.drop()
        fake.connect()
        compacting.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(controls.busy(Operation.COMPACT))
        assertEquals("The connection was lost. The outcome is unknown.", controls.failure)
        assertEquals(1, fake.params("sessions.compact").size)
        assertEquals(1, fake.params("sessions.setModel").size)
    }

    @Test
    fun everyStateAllowsSwitchingButOnlyFinishedSessionsCanCompact() = runTest {
        open()
        for (state in SessionState.entries) {
            fake.change(conversation(state = state.wire))
            testScheduler.runCurrent()
            val finished =
                state in listOf(SessionState.DONE, SessionState.STOPPED, SessionState.ERROR)
            controls.changeModel(connection, session, ModelChoice())
            val before = fake.params("sessions.compact").size
            fake.failNext("sessions.compact", "unsupported", "ignored")
            controls.compact(connection, "fake")
            testScheduler.runCurrent()
            assertEquals(before + if (finished) 1 else 0, fake.params("sessions.compact").size)
            if (finished) assertEquals("The agent does not offer this.", controls.failure)
        }
        assertEquals(SessionState.entries.size, fake.params("sessions.setModel").size)
    }

    @Test
    fun aMissingChoiceRequiresReselectionAndPendingChoicesStayFrozen() = runTest {
        open()
        openForm()
        val original = choices
        choose(ModelChoice("a", "high"))
        form.start(connection, original)
        form.chooseModel(connection, "next", choices.choice, ModelChoice())
        choose(ModelChoice("b", "low"))
        assertEquals(ModelChoice("a", "high"), choices.choice)
        fake.drop()
        fake.models["fake"] = listing(model("a", "low"))
        val waiting = fake.hold("agents.models")
        fake.connect()
        testScheduler.runCurrent()
        form.start(connection, choices)
        waiting.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(form.unavailable)
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        choose(ModelChoice("a", "low"))
        assertFalse(form.unavailable)
        val sent = choices
        val gate = fake.hold("sessions.start")
        repeat(2) { form.start(connection, sent) }
        testScheduler.runCurrent()
        choose(ModelChoice())
        form.chooseAgent("next")
        form.edit("changed")
        assertSame(sent, choices)
        fake.failNext("sessions.send", "agent_unavailable", "not ready")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("agent", "fake")
                put("mode", "full-access")
                put("model", "a")
                put("thinkingLevel", "low")
            },
            fake.params("sessions.start").single(),
        )
        val id = checkNotNull(form.destination)
        assertEquals(sendMessage(id, "first").params, fake.params("sessions.send").single())
        val created = owner.composerFor(id, fake.epoch)
        assertEquals("first", created.draft.text)
        assertEquals("not ready", created.failure)
    }

    @Test
    fun aRefusedStartKeepsTheDraftAndTheExplicitModelAndAFailedListAllowsDefault() = runTest {
        open()
        openForm()
        choose(ModelChoice("c"))
        fake.failNext("sessions.start", "model_unavailable", "no longer available")
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertEquals("no longer available", form.failure)
        assertEquals("first", choices.draft.text)
        assertEquals(ModelChoice("c"), choices.choice)
        assertEquals(
            startSession("p", "fake", PermissionMode.FULL_ACCESS, "c").params,
            fake.params("sessions.start").single(),
        )
        assertTrue(fake.params("sessions.send").isEmpty())
        fake.drop()
        fake.failNext("agents.models", "agent_unavailable", "x".repeat(301))
        fake.connect()
        testScheduler.runCurrent()
        val failure = owner.models.current(connection, "fake") as SessionResult.Failure
        assertEquals("x".repeat(300), failure.displayMessage())
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
        choose(ModelChoice())
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("sessions.start").size)
        assertFalse("model" in fake.params("sessions.start").last())
    }

    @Test
    fun anExplicitStartRechecksItsListOnTheWorker() = runTest {
        open()
        openForm()
        choose(ModelChoice("b", "high"))
        worker.paused = true
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertNotNull(form.pending)
        form.checkModels("fake", emptyList())
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        assertEquals("first", choices.draft.text)
        assertNull(form.pending)
    }

    @Test
    fun agentChangesAndNewVisitsResetChoicesAndDefaultDoesNotNeedAList() = runTest {
        open()
        openForm()
        choose(ModelChoice("a", "low"))
        form.chooseAgent("next")
        assertEquals(ModelChoice(), choices.choice)
        form.chooseAgent("fake")
        testScheduler.runCurrent()
        choose(ModelChoice("a", "high"))
        assertEquals("high", choices.choice.level)
        form.close()
        val held = fake.hold("agents.models")
        openForm()
        assertEquals(ModelChoice(), choices.choice)
        assertNull(owner.models.offered(connection, "fake"))
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertEquals(
            startSession("p", "fake", PermissionMode.FULL_ACCESS).params,
            fake.params("sessions.start").single(),
        )
        held.complete(Unit)
    }
}
