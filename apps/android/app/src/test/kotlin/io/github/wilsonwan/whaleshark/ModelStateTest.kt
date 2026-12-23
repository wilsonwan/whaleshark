package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.CompletableDeferred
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

internal fun model(
    id: String,
    vararg levels: String,
    default: Boolean = false,
    level: String? = null,
) = buildJsonObject {
    put("id", id)
    put("name", "Name $id")
    put("description", JsonNull)
    put("default", default)
    put("defaultThinkingLevel", level)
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
        get() = fake.directory.snapshot.value.let { form.choices(it, it.projectList(null)) }

    private suspend fun TestScope.open(
        link: (FakeMachine) -> MachineLink = { it },
        setup: FakeMachine.() -> Unit = {},
    ) {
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
        owner =
            MachineSessions(link(fake), "office", backgroundScope, MutableStateFlow(null), worker)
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
        form.chooseModelOf("next", null)
        testScheduler.runCurrent()
        form.chooseModelOf("none", null)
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
        lateinit var held: CompletableDeferred<Unit>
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
        lateinit var held: CompletableDeferred<Unit>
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
    fun returningDuringAnAgentRefreshRequiresANewModelRead() = runTest {
        lateinit var models: CompletableDeferred<Unit>
        open { models = hold("agents.models") }
        val agents = fake.hold("agents.list")
        owner.selected.value = "other"
        testScheduler.runCurrent()
        owner.selected.value = "s"
        testScheduler.runCurrent()
        fake.models["fake"] = listing(model("fresh"))
        agents.complete(Unit)
        testScheduler.runCurrent()
        models.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.models").size)
        assertEquals("fresh", owner.models.offered(connection, "fake")!!.single().id)
        controls.changeModel(connection, session, ModelChoice("b"))
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.setModel").isEmpty())
    }

    @Test
    fun aSwitchSetsAModelThatIsNotTheAgentsDefault() = runTest {
        open { models["next"] = listing(model("d", default = true), model("e")) }
        owner.models.readAlso(setOf("next"))
        testScheduler.runCurrent()
        suspend fun back() = fake.change(conversation())
        controls.switchAgent(connection, "fake", "next", "d")
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.setModel").isEmpty())
        back()
        testScheduler.runCurrent()
        controls.switchAgent(connection, "fake", "next", "e")
        testScheduler.runCurrent()
        assertEquals(setModel("s", "e", null).params, fake.params("sessions.setModel").single())
        assertNull(controls.failure)
        back()
        testScheduler.runCurrent()
        fake.failNext("sessions.setModel", "model_unavailable", "gone")
        controls.switchAgent(connection, "fake", "next", "e")
        testScheduler.runCurrent()
        assertEquals("The agent switched, but the model did not change: gone", controls.failure)
        back()
        testScheduler.runCurrent()
        fake.failNext("sessions.switchAgent", "agent_unavailable", "no")
        controls.switchAgent(connection, "fake", "next", "e")
        testScheduler.runCurrent()
        assertEquals("no", controls.failure)
        assertEquals(2, fake.params("sessions.setModel").size)
    }

    @Test
    fun aModelCountsAsUsedOnceAMessageWentToIt() = runTest {
        open()
        controls.changeModel(connection, session, ModelChoice("b"))
        testScheduler.runCurrent()
        assertTrue(owner.recent.isEmpty())
        fake.failNext("sessions.send", "timed_out", "no")
        controls.draft = Draft("hello")
        controls.send(connection, controls.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        assertTrue(owner.recent.isEmpty())
        controls.send(connection, controls.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        val b = UsedModel("fake", "b", "Name b")
        assertEquals(listOf(b), owner.recent)
        openForm()
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertEquals(listOf(UsedModel("fake", "a", "Name a"), b), owner.recent)
    }

    @Test
    fun aReadFromThePreviousConnectionCannotConsumeTheNewRead() = runTest {
        val previous = CompletableDeferred<Unit>()
        open(
            link = { machine ->
                object : MachineLink by machine {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        val reply = machine.callOn(connection, method, params)
                        if (method == "agents.models") previous.await()
                        return reply
                    }
                }
            }
        )
        assertEquals(1, fake.params("agents.models").size)
        fake.drop()
        fake.models["fake"] = listing(model("fresh"))
        val current = fake.hold("agents.models")
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.models").size)
        previous.complete(Unit)
        testScheduler.runCurrent()
        assertNull(owner.models.current(connection, "fake"))
        current.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("fresh", owner.models.offered(connection, "fake")!!.single().id)
    }

    @Test
    fun theReplacementAgentDoesNotInheritARefusalButLostRepliesStillMatter() = runTest {
        open()
        for (lost in listOf(false, true)) {
            val held = fake.hold("sessions.setModel")
            fake.failNext("sessions.setModel", "model_unavailable", "old agent refused b")
            controls.changeModel(connection, session, ModelChoice("b"))
            testScheduler.runCurrent()
            assertTrue(controls.busy(Operation.MODEL))
            fake.change(conversation("next"))
            testScheduler.runCurrent()
            if (lost) fake.drop()
            held.complete(Unit)
            testScheduler.runCurrent()
            assertFalse(controls.busy(Operation.MODEL))
            if (lost)
                assertEquals("The connection was lost. The outcome is unknown.", controls.failure)
            else {
                assertNull(controls.failure)
                fake.change(conversation())
                testScheduler.runCurrent()
            }
        }
    }

    @Test
    fun anObsoleteCompactRefusalDoesNotFollowTheReplacementAgent() = runTest {
        open()
        val held = fake.hold("sessions.compact")
        fake.failNext("sessions.compact", "session_busy", "old agent busy")
        controls.showContext("fake")
        controls.compact(connection, "fake")
        testScheduler.runCurrent()
        assertTrue(controls.busy(Operation.COMPACT))
        fake.change(conversation("next"))
        testScheduler.runCurrent()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(controls.busy(Operation.COMPACT))
        assertNull(controls.failure)
        assertNull(controls.compactFailure)
    }

    @Test
    fun staleTapsAreRejectedBeforeDispatchEvenWithIdenticalModelLists() = runTest {
        open { models["next"] = fullList }
        val shown = session
        fake.change(conversation("next"))
        testScheduler.runCurrent()
        assertEquals("b", owner.models.offered(connection, "next")!![1].id)
        controls.changeModel(connection, shown, ModelChoice("b"))
        assertFalse(controls.busy(Operation.MODEL))
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.setModel").isEmpty())
    }

    @Test
    fun staleSelectionBlocksATapBeforeTheCollectorRuns() = runTest {
        open()
        val current = session
        owner.selected.value = "other"
        controls.changeModel(connection, current, ModelChoice("b"))
        assertFalse(controls.busy(Operation.MODEL))
        owner.selected.value = "s"
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.setModel").isEmpty())
    }

    @Test
    fun theWorkerChecksTheAgentEvenWhenBothListsOfferTheSameChoice() = runTest {
        val replacement =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), conversation("next")))
        replacement.connect()
        var replaced = false
        open(
            link = { machine ->
                object : MachineLink by machine {
                    override val directory
                        get() = if (replaced) replacement.directory else machine.directory
                }
            }
        ) {
            models["next"] = fullList
        }
        openForm()
        form.chooseModelOf("next", null)
        testScheduler.runCurrent()
        worker.paused = true
        controls.changeModel(connection, session, ModelChoice("b"))
        testScheduler.runCurrent()
        assertTrue(controls.busy(Operation.MODEL))
        replaced = true
        assertEquals("next", session.agent)
        assertEquals("b", owner.models.offered(connection, session.agent)!![1].id)
        worker.resume()
        testScheduler.runCurrent()
        assertFalse(controls.busy(Operation.MODEL))
        assertTrue(fake.params("sessions.setModel").isEmpty())
    }

    @Test
    fun aHoldBlocksCompactionEvenOnAFinishedSession() = runTest {
        open()
        fake.change(
            conversation().sessionData {
                putJsonObject("hold") {
                    put("reason", "wait")
                    put("until", 1234)
                }
            }
        )
        testScheduler.runCurrent()
        assertEquals(SessionState.DONE, session.state)
        controls.compact(connection, "fake")
        assertFalse(controls.busy(Operation.COMPACT))
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.compact").isEmpty())
    }

    @Test
    fun aStartCannotCrossEpochs() = runTest {
        open()
        openForm()
        form.start(connection, choices.copy(epoch = "wrong"))
        assertNull(form.pending)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun aStaleChoiceCannotReplaceANewerSelection() = runTest {
        open()
        openForm()
        val first = choices
        val selected = ModelChoice("b")
        choose(selected)
        form.chooseModel(connection, "fake", first.choice, ModelChoice("c"))
        assertEquals(selected, choices.choice)
    }

    @Test
    fun aDisconnectedFormCallbackCannotResetTheModel() = runTest {
        open()
        openForm()
        val selected = ModelChoice("b")
        choose(selected)
        val old = connection
        fake.drop()
        form.chooseModel(old, "fake", selected, ModelChoice())
        assertEquals(selected, choices.choice)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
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
        assertNull(form.pending)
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
        form.chooseModelOf("next", null)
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
    fun anAgentChangeResetsTheModelAVisitKeepsItAndDefaultDoesNotNeedAList() = runTest {
        open()
        openForm()
        choose(ModelChoice("a", "low"))
        form.chooseModelOf("next", null)
        assertEquals(ModelChoice(), choices.choice)
        form.chooseModelOf("fake", null)
        testScheduler.runCurrent()
        choose(ModelChoice("a", "high"))
        assertEquals("high", choices.choice.level)
        form.close()
        openForm()
        assertEquals("high", choices.choice.level)
        form.close()
        form.edit("")
        val held = fake.hold("agents.models")
        openForm()
        form.edit("first")
        assertEquals(ModelChoice("a", "high"), choices.choice)
        assertNull(owner.models.offered(connection, "fake"))
        form.chooseModelOf("fake", null)
        assertEquals(ModelChoice(), choices.choice)
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertEquals(
            startSession("p", "fake", PermissionMode.FULL_ACCESS).params,
            fake.params("sessions.start").single(),
        )
        held.complete(Unit)
    }
}
