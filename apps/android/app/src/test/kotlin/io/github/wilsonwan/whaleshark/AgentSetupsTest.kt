package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.SetupAction.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun setupAgents(
    state: String = "unknown",
    provider: Boolean = false,
    command: String? = "fixture install",
    sign: Boolean = true,
    unattended: Boolean = false,
    steps: Boolean = false,
    id: String = "future7",
    signInUnknown: Boolean = false,
    preparation: String? = null,
    canAdd: Boolean = false,
    newer: Boolean? = null,
) = buildJsonObject {
    putJsonArray("agents") {
        addJsonObject {
            put("id", id)
            put("name", "Fixture")
            put("state", state)
            if (signInUnknown) put("signInUnknown", true)
            if (newer != null) {
                put("version", if (newer) "2.5.1" else "2.7.0")
                putJsonObject("release") {
                    put("latestVersion", "2.6.7")
                    put("checkedAt", 1000)
                    put("newer", newer)
                }
            } else put("version", JsonNull)
            put("message", "Check this agent")
            putJsonObject("setup") {
                putJsonObject("install") {
                    put("command", command)
                    put("docs", "https://example.test/docs")
                    if (unattended) put("unattended", true)
                    if (preparation != null) put("preparation", preparation)
                }
                if (sign)
                    putJsonObject("signIn") {
                        put(
                            "command",
                            if (provider) "fixture login <provider>" else "fixture login",
                        )
                        put("docs", JsonNull)
                        put("provider", provider)
                        if (steps) put("steps", true)
                        if (steps && provider) {
                            putJsonObject("providerMethods") {
                                put("canAdd", canAdd)
                                put("apiKeyCommand", "fixture key <provider>")
                            }
                            putJsonArray("commonProviders") {
                                addJsonObject {
                                    put("id", "acme")
                                    put("name", "Acme")
                                }
                                addJsonObject {
                                    put("id", "keys")
                                    put("name", "Only keys")
                                    put("apiKey", true)
                                }
                            }
                        }
                    }
                else put("signIn", JsonNull)
            }
        }
    }
}

internal fun setupId(n: Int = 1) = "aaaaaaaa-bbbb-4ccc-8ddd-" + n.toString().padStart(12, '0')

internal fun setupRun(
    n: Int = 1,
    action: SetupAction = SIGN_IN,
    state: String = "running",
    agent: String = "future7",
    text: String? = null,
    waiting: Boolean = false,
    reason: String? = null,
) = buildJsonObject {
    put("id", setupId(n))
    put("action", action.wire)
    put("agent", agent)
    put("state", state)
    put("started", 1)
    put("ended", if (state == "running") null else 2)
    put("exitCode", JsonNull)
    put("check", if (state == "running") null else "signed-out")
    if (text != null) put("text", text)
    if (waiting) put("waiting", true)
    if (reason != null) put("reason", reason)
}

internal suspend fun FakeMachine.setupChange(run: JsonObject) =
    emit(Event("agents.setupChanged", buildJsonObject { put("run", run) }))

internal suspend fun FakeMachine.modelsChange(agent: String) =
    emit(Event("agents.modelsChanged", buildJsonObject { put("agent", agent) }))

internal suspend fun FakeMachine.output(
    text: String,
    n: Int = 1,
    replace: Boolean = false,
    link: String? = null,
) =
    emit(
        Event(
            "agents.setupOutput",
            buildJsonObject {
                put("run", setupId(n))
                put("text", text)
                if (replace) put("replace", true)
                if (link != null) put("link", link)
            },
        )
    )

internal suspend fun FakeMachine.step(
    step: Int,
    n: Int = 1,
    fields: JsonObjectBuilder.() -> Unit = {},
) =
    emit(
        Event(
            "agents.setupStep",
            buildJsonObject {
                put("run", setupId(n))
                put("step", step)
                fields()
            },
        )
    )

internal fun JsonObjectBuilder.line(question: String, secret: Boolean, optional: Boolean = false) {
    putJsonObject("ask") {
        put("kind", "line")
        put("question", question)
        put("secret", secret)
        if (optional) put("optional", true)
    }
}

class AgentSetupsTest {
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private val store
        get() = machine.setups

    private val connection
        get() = checkNotNull(machine.connection)

    private val agent
        get() = checkNotNull(machine.agents.agent(connection, "future7"))

    private val target
        get() = checkNotNull(store.view)

    private suspend fun TestScope.prepare(provider: Boolean = false, unattended: Boolean = false) {
        fake =
            FakeMachine(
                backgroundScope,
                agents = setupAgents(provider = provider, unattended = unattended),
            )
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        machine = MachineSessions(fake, "office", backgroundScope, MutableStateFlow(null), worker)
        store.open()
        testScheduler.runCurrent()
    }

    @Test
    fun agentsWithoutReleaseInformationNeedToBeOutdatedAndUnattended() = runTest {
        prepare(unattended = true)
        val old = agent.copy(state = AgentState.OUTDATED)
        assertEquals(listOf(old), store.updates(listOf(agent, old, old.copy(setup = null))))
        store.install(connection, old)
        assertTrue(store.updates(listOf(old)).isEmpty())
    }

    @Test
    fun optionalUpdatesKeepSignInAndJoinTheBulkQueue() = runTest {
        prepare(unattended = true)
        val row =
            agent.copy(
                state = AgentState.SIGNED_OUT,
                version = "2.5.1",
                release = AgentRelease("2.6.7", 1000L, true),
            )
        val ready = row.copy(id = "second", state = AgentState.READY)
        assertTrue(row.offers(SIGN_IN))
        assertTrue(row.offers(INSTALL))
        val updates = store.updates(listOf(row, ready, ready.copy(release = null)))
        assertEquals(listOf(row, ready), updates)
        fake.failNext("agents.setupStart", "session_busy", "A session is working.")
        fake.setupStart = setupRun(action = INSTALL, agent = ready.id)
        store.updateAll(connection, updates)
        testScheduler.runCurrent()
        assertEquals(
            listOf(row.id, ready.id),
            fake.params("agents.setupStart").map { it.getValue("agent").jsonPrimitive.content },
        )
        assertEquals("A session is working.", store.installFailure(row)?.reason)
        assertEquals("Updating…", store.installWords(ready))
    }

    @Test
    fun checkingOnAnOlderServerSendsNoExtraFields() = runTest {
        prepare(unattended = true)
        fake.agents = setupAgents("ready", unattended = true, newer = true)
        machine.agents.checkUpdates(connection)
        testScheduler.runCurrent()
        assertTrue(fake.params("agents.list").last().isEmpty())
        assertNull(agent.release)
        assertFalse(agent.offers(INSTALL))
    }

    @Test
    fun onlyTheUpdateBeingSentIsLaunching() = runTest {
        prepare(unattended = true)
        val first = agent.copy(state = AgentState.OUTDATED)
        val next = first.copy(id = "other")
        val gate = fake.hold("agents.setupStart")
        fake.setupStart = setupRun(action = INSTALL)
        store.updateAll(connection, listOf(first, next))
        assertEquals("Updating…", store.installWords(first))
        assertEquals("Waiting…", store.installWords(next))
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.setupStart").size)
        assertEquals("Updating…", store.installWords(first))
        assertEquals("Waiting…", store.installWords(next))
        assertNotNull(store.blocked(next.id, INSTALL))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.setupStart").size)
    }

    @Test
    fun aBusyAgentDoesNotPreventTheNextUpdate() = runTest {
        prepare(unattended = true)
        val first = agent.copy(state = AgentState.OUTDATED)
        val next = first.copy(id = "other")
        fake.failNext("agents.setupStart", "session_busy", "A session is working.")
        fake.setupStart = setupRun(action = INSTALL, agent = next.id)
        store.updateAll(connection, listOf(first, next))
        testScheduler.runCurrent()
        assertEquals(
            listOf(first.id, next.id),
            fake.params("agents.setupStart").map { it.getValue("agent").jsonPrimitive.content },
        )
        assertEquals("A session is working.", store.installFailure(first)?.reason)
        assertEquals("Updating…", store.installWords(next))
    }

    private fun start(action: SetupAction = SIGN_IN, provider: String = "") {
        fake.setupStart = setupRun(action = action)
        store.review(connection, agent, action)
        store.start(target, provider) { true }
    }

    @Test
    fun aSignInKeepsTheConnectionOpenUntilItEnds() = runTest {
        prepare()
        var held = 0
        store.keepOpen = {
            held++
            { held-- }
        }
        start()
        testScheduler.runCurrent()
        assertEquals(1, held)
        fake.setupChange(setupRun(state = "failed"))
        testScheduler.runCurrent()
        assertEquals(0, held)
        start()
        testScheduler.runCurrent()
        fake.setupStart = setupRun(2)
        store.leave()
        assertEquals(0, held)
        store.review(connection, agent, SIGN_IN)
        store.start(target, "") { true }
        testScheduler.runCurrent()
        assertEquals(1, held)
        fake.restart()
        testScheduler.runCurrent()
        assertEquals(0, held)
    }

    @Test
    fun offersAndExpandedCommands() = runTest {
        prepare(true)
        for (state in AgentState.entries) {
            val row = agent.copy(state = state)
            val setup = checkNotNull(row.setup)
            assertEquals(
                state !in listOf(AgentState.READY, AgentState.SIGNED_OUT),
                row.offers(INSTALL),
            )
            assertEquals(
                state !in listOf(AgentState.MISSING, AgentState.OUTDATED),
                row.offers(SIGN_IN),
            )
            assertFalse(row.copy(setup = null).offers(INSTALL))
            assertFalse(row.copy(setup = null).offers(SIGN_IN))
            assertFalse(row.copy(setup = setup.copy(install = null)).offers(INSTALL))
            assertFalse(row.copy(setup = setup.copy(signIn = null)).offers(SIGN_IN))
        }
        val row =
            agent.copy(
                setup = AgentSetup(null, SignInOffer("a".repeat(480) + "<provider>", null, true))
            )
        val review = SetupReview(connection, row, SIGN_IN)
        assertTrue(review.accepts("b".repeat(20)))
        assertFalse(review.accepts("b".repeat(21)))
        assertFalse(review.accepts(""))
    }

    @Test
    fun earlyOutputBelongsOnlyToTheReplyAndEndWinsOverReply() = runTest {
        prepare()
        val gate = fake.hold("agents.setupStart")
        start()
        store.start(target, "") { true }
        store.back()
        assertTrue(target.starting)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.setupStart").size)
        fake.output("unrelated", 2, link = "https://example.test/unrelated")
        fake.output("one\n10")
        fake.setupChange(setupRun())
        fake.output("%")
        fake.output("20%", replace = true)
        assertFalse(store.owns(setupId()))
        assertNull(store.tail(setupId()))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(store.owns(setupId()))
        assertEquals("one\n20%", store.tail(setupId())?.text)
        assertNull(store.tail(setupId(2)))
        assertNull(store.tail(setupId())?.link)
        fake.setupChange(setupRun(state = "failed"))
        testScheduler.runCurrent()
        assertNull(store.tail(setupId()))
        store.back()
        val second = fake.hold("agents.setupStart")
        start(INSTALL)
        fake.setupStart = setupRun(3, INSTALL)
        testScheduler.runCurrent()
        fake.setupChange(setupRun(3, INSTALL))
        fake.output("kept", 3)
        fake.setupChange(setupRun(3, INSTALL, "stopped"))
        second.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(SetupState.STOPPED, target.run?.state)
        assertFalse(store.owns(setupId(3)))
        assertEquals("kept", store.tail(setupId(3))?.text)
        store.back()
        assertNull(store.tail(setupId(3)))
    }

    @Test
    fun interleavedInstallAndPrivateRunAndByteBoundary() = runTest {
        prepare()
        start()
        testScheduler.runCurrent()
        fake.setupChange(setupRun(2, INSTALL, agent = "other"))
        fake.output("first")
        fake.output("old", 2)
        fake.output("second", 2, true)
        fake.output("private", replace = true)
        testScheduler.runCurrent()
        assertEquals("private", store.tail(setupId())?.text)
        assertEquals("second", store.tail(setupId(2))?.text)
        assertFalse(store.owns(setupId(2)))
        val tail = SetupTail()
        repeat(4) { tail.append(SetupOutputEvent(setupId(), "🐋".repeat(16384), null, false)) }
        assertEquals(262144, tail.text.encodeToByteArray().size)
        tail.append(SetupOutputEvent(setupId(), "a", null, false))
        assertTrue(tail.text == "🐋".repeat(65535) + "a")
    }

    @Test
    fun restrictionsReserveSlotsAndReleaseThemOnEnd() = runTest {
        prepare()
        start(INSTALL)
        assertNotNull(store.blocked("other", INSTALL))
        assertNotNull(store.blocked("future7", SIGN_IN))
        assertNull(store.blocked("other", SIGN_IN))
        testScheduler.runCurrent()
        store.back()
        for (i in 2..4) fake.setupChange(setupRun(i, agent = "other$i"))
        testScheduler.runCurrent()
        assertNotNull(store.blocked("other", SIGN_IN))
        fake.setupChange(setupRun(2, state = "succeeded", agent = "other2"))
        testScheduler.runCurrent()
        assertNull(store.blocked("other", SIGN_IN))
        assertNotNull(store.blocked("other", INSTALL))
        fake.setupChange(setupRun(action = INSTALL, state = "timed-out"))
        testScheduler.runCurrent()
        assertNull(store.blocked("other", INSTALL))
    }

    @Test
    fun aServerThatQueuesTakesAnotherInstallAndLetsAnyoneStopIt() = runTest {
        prepare(unattended = true)
        for (i in 2..4) fake.setupChange(setupRun(i, agent = "other$i"))
        fake.setupChange(setupRun(5, INSTALL, agent = "other5"))
        testScheduler.runCurrent()
        assertNull(store.blocked("future7", INSTALL))
        fake.setupStart = setupRun(action = INSTALL, waiting = true)
        store.install(connection, agent)
        assertNotNull(store.blocked("future7", INSTALL))
        store.install(connection, agent)
        testScheduler.runCurrent()
        assertNull(store.view)
        assertEquals(1, fake.params("agents.setupStart").size)
        assertEquals("Waiting for other5", store.installWords(agent))
        assertNotNull(store.blocked("future7", INSTALL))
        fake.drop()
        fake.setupRuns = listOf(setupRun(action = INSTALL, text = "on"))
        fake.connect()
        testScheduler.runCurrent()
        val run = checkNotNull(store.running("future7"))
        assertFalse(run.waiting)
        assertFalse(store.owns(run.id))
        store.cancel(run)
        testScheduler.runCurrent()
        assertEquals("Stopping…", store.installWords(agent))
        assertEquals(1, fake.params("agents.setupStop").size)
    }

    @Test
    fun aRefusedStopIsSaidAndTheInstallGoesOn() = runTest {
        prepare(unattended = true)
        fake.setupChange(setupRun(action = INSTALL))
        testScheduler.runCurrent()
        fake.failNext("agents.setupStop", "session_busy", "Refused")
        store.cancel(checkNotNull(store.running("future7")))
        testScheduler.runCurrent()
        assertEquals("Refused", store.error(setupId()))
        assertEquals("Installing…", store.installWords(agent))
    }

    @Test
    fun pendingCallsCheckTheirTargetAgainAndNeverRepeat() = runTest {
        prepare(true)
        store.review(connection, agent, SIGN_IN)
        worker.paused = true
        var same = true
        store.start(target, "demo") { same }
        testScheduler.runCurrent()
        same = false
        worker.resume()
        testScheduler.runCurrent()
        store.leave()
        start(INSTALL)
        machine.agents.refresh(connection)
        testScheduler.runCurrent()
        store.leave()
        start(INSTALL)
        store.leave()
        testScheduler.runCurrent()
        start(INSTALL)
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        assertTrue(fake.params("agents.setupStart").isEmpty())
        store.leave()
        start(INSTALL)
        testScheduler.runCurrent()
        store.send(target, setupId(), "fixture")
        store.stop(target, setupId())
        store.leave()
        testScheduler.runCurrent()
        assertTrue(fake.params("agents.setupInput").isEmpty())
        assertTrue(fake.params("agents.setupStop").isEmpty())
    }

    @Test
    fun failuresNeverEchoAndBusyDoesNotReplay() = runTest {
        prepare(true)
        fake.failNext("agents.setupStart", "session_busy", "private")
        start(provider = "private")
        testScheduler.runCurrent()
        assertFalse(target.error!!.contains("private"))
        fake.failNext("agents.setupStart", "setup_busy", "private")
        store.start(target, "private") { true }
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.setupRuns").size)
        assertEquals(2, fake.params("agents.setupStart").size)
        store.leave()
        start(provider = "private")
        testScheduler.runCurrent()
        val hold = fake.hold("agents.setupInput")
        fake.failNext("agents.setupInput", "private", "private")
        repeat(2) { store.send(target, setupId(), "private") }
        testScheduler.runCurrent()
        assertTrue(store.sending(setupId()))
        hold.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.setupInput").size)
        assertFalse(target.error!!.contains("private"))
        fake.failNext("agents.setupStop", "session_busy", "Refused")
        repeat(2) { store.stop(target, setupId()) }
        testScheduler.runCurrent()
        assertEquals("Refused", target.error)
        assertTrue(store.owns(setupId()))
        assertFalse(store.stopping(setupId()))
        fake.setupRuns = listOf(setupRun())
        fake.failNext("agents.setupStop", "not_allowed", "Denied")
        store.stop(target, setupId())
        testScheduler.runCurrent()
        assertFalse(store.owns(setupId()))
        assertEquals(2, fake.params("agents.setupStop").size)
    }

    @Test
    fun reconnectRestoresInstallAndNeverControlThenFindsExpiredRun() = runTest {
        prepare()
        start(INSTALL)
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        assertTrue(target.interrupted)
        fake.setupRuns = listOf(setupRun(action = INSTALL, text = "restored"))
        fake.connect()
        testScheduler.runCurrent()
        fake.output(" plus")
        testScheduler.runCurrent()
        assertEquals("restored plus", store.tail(setupId())?.text)
        assertFalse(store.owns(setupId()))
        fake.setupRuns = emptyList()
        fake.restart()
        testScheduler.runCurrent()
        assertTrue(target.unavailable)
        assertNull(store.running("future7"))
        assertEquals(1, fake.params("agents.setupStart").size)
    }

    @Test
    fun staleListDoesNotOverwriteNewOfferOrEnd() = runTest {
        prepare()
        start(INSTALL)
        testScheduler.runCurrent()
        val old = fake.hold("agents.list")
        machine.agents.refresh(connection)
        val snapshot = fake.hold("agents.setupRuns")
        fake.setupRuns = listOf(setupRun(action = INSTALL, text = "old"))
        store.refresh()
        testScheduler.runCurrent()
        fake.agents = setupAgents("signed-out", sign = false)
        val end = setupRun(action = INSTALL, state = "succeeded")
        fake.setupRuns = listOf(end)
        fake.setupChange(end)
        testScheduler.runCurrent()
        assertNull(agent.setup?.signIn)
        old.complete(Unit)
        snapshot.complete(Unit)
        testScheduler.runCurrent()
        assertNull(agent.setup?.signIn)
        assertEquals(SetupState.SUCCEEDED, target.run?.state)
        assertNull(store.running("future7"))
    }

    @Test
    fun hiddenAndReconnectedSignInKeepsNoPrivateOutput() = runTest {
        prepare()
        start()
        testScheduler.runCurrent()
        fake.output("transient", link = "https://example.test/login")
        testScheduler.runCurrent()
        kotlinx.coroutines.delay(29000)
        assertTrue(store.owns(setupId()))
        assertNotNull(store.tail(setupId())?.link)
        kotlinx.coroutines.delay(1000)
        fake.drop()
        testScheduler.runCurrent()
        assertNull(store.tail(setupId()))
        fake.setupRuns = List(8) { setupRun(it + 1, state = "stopped") }
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(SetupState.STOPPED, target.run?.state)
        assertFalse(store.owns(setupId()))
        assertEquals(1, fake.params("agents.setupStart").size)
    }

    @Test
    fun outputDuringInitialSnapshotRequestsFreshHistory() = runTest {
        prepare()
        fake.drop()
        testScheduler.runCurrent()
        val gate = fake.hold("agents.setupRuns")
        fake.setupRuns = listOf(setupRun(action = INSTALL, text = "before"))
        fake.connect()
        testScheduler.runCurrent()
        assertNotNull(store.blocked("other", SIGN_IN))
        fake.output("overlap")
        testScheduler.runCurrent()
        fake.setupRuns = listOf(setupRun(action = INSTALL, text = "before overlap"))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("before overlap", store.tail(setupId())?.text)
        assertEquals(3, fake.params("agents.setupRuns").size)
    }

    @Test
    fun lostStartIsUnknownAndReconnectNeverReplaysIt() = runTest {
        prepare()
        val gate = fake.hold("agents.setupStart")
        start()
        testScheduler.runCurrent()
        fake.output("private")
        fake.drop()
        testScheduler.runCurrent()
        assertTrue(target.error!!.contains("unknown"))
        fake.setupRuns = listOf(setupRun())
        fake.connect()
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(store.owns(setupId()))
        assertNull(store.tail(setupId()))
        assertNotNull(store.blocked("future7", SIGN_IN))
        assertEquals(1, fake.params("agents.setupStart").size)
    }

    @Test
    fun newOfferRequiredAfterRefusalAndSetupErrorsAreBounded() = runTest {
        prepare()
        for (code in
            listOf("invalid_params", "unknown_agent", "unsupported", "agent_unavailable")) {
            val reads = fake.params("agents.list").size
            fake.failNext("agents.setupStart", code, "x".repeat(2000))
            start(INSTALL)
            testScheduler.runCurrent()
            assertEquals(300, target.error!!.length)
            assertFalse(target.review!!.valid)
            assertEquals(reads + 1, fake.params("agents.list").size)
            store.leave()
        }
    }

    @Test
    fun onlyFourEarlyTailsAndNoPrivateDataAfterLeaving() = runTest {
        prepare()
        val gate = fake.hold("agents.setupStart")
        start()
        testScheduler.runCurrent()
        for (index in 2..5) fake.output("other", index)
        fake.output("overflow", link = "https://example.test/overflow")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(store.tail(setupId()))
        fake.output("now owned", link = "https://example.test/owned")
        testScheduler.runCurrent()
        assertEquals("now owned", store.tail(setupId())?.text)
        store.leave()
        assertNull(store.tail(setupId()))
        assertFalse(store.owns(setupId()))
    }

    @Test
    fun staleStartWithMismatchedReplyNeverGrantsControl() = runTest {
        prepare()
        start()
        fake.setupStart = setupRun(agent = "other")
        testScheduler.runCurrent()
        assertFalse(store.owns(setupId()))
        assertNull(target.run)
        assertTrue(target.error!!.contains("unknown"))
    }

    @Test
    fun lateInstallReplyFindsItsOwnEndAndTailAfterOtherSummaries() = runTest {
        prepare()
        val gate = fake.hold("agents.setupStart")
        start(INSTALL)
        testScheduler.runCurrent()
        fake.setupChange(setupRun(2, INSTALL))
        fake.output("another install", 2)
        fake.setupChange(setupRun(2, INSTALL, "failed"))
        fake.setupChange(setupRun(action = INSTALL))
        fake.output("our install")
        fake.setupChange(setupRun(action = INSTALL, state = "succeeded"))
        repeat(8) { fake.setupChange(setupRun(3 + it, state = "stopped", agent = "other")) }
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(SetupState.SUCCEEDED, target.run?.state)
        assertEquals("our install", store.tail(setupId())?.text)
        assertNull(store.tail(setupId(2)))
        assertFalse(store.owns(setupId()))
        store.back()
        assertNull(store.tail(setupId()))
    }

    @Test
    fun stopRefusalFollowsTheInstallAcrossBack() = runTest {
        prepare()
        start(INSTALL)
        testScheduler.runCurrent()
        val run = checkNotNull(target.run)
        val hold = fake.hold("agents.setupStop")
        fake.failNext("agents.setupStop", "session_busy", "Still running")
        store.stop(target, run.id)
        testScheduler.runCurrent()
        store.back()
        store.watch(run)
        hold.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(store.owns(run.id))
        assertEquals("Still running", target.error)
        store.back()
        store.watch(run)
        assertEquals("Still running", target.error)
    }

    @Test
    fun replacementAndTrimmingCountUnpairedSurrogates() {
        val tail = SetupTail("x" + "\uD800".repeat(87381))
        tail.append(SetupOutputEvent(setupId(), "a", null, false))
        assertEquals("\uD800".repeat(87381) + "a", tail.text)
        tail.append(SetupOutputEvent(setupId(), "🐋\nnew", null, true))
        tail.append(SetupOutputEvent(setupId(), "\uD800", null, true))
        tail.append(SetupOutputEvent(setupId(), "\uDC00", null, false))
        tail.append(SetupOutputEvent(setupId(), "x".repeat(262144 - 9), null, false))
        assertTrue(tail.text.startsWith("🐋\n\uD800\uDC00"))
        tail.append(SetupOutputEvent(setupId(), "x", null, false))
        assertTrue(tail.text.startsWith("\n\uD800\uDC00"))
    }

    @Test
    fun queuedEventFromClosedConnectionDoesNotFinishTheInstall() = runTest {
        prepare()
        start(INSTALL)
        testScheduler.runCurrent()
        val gate = fake.hold("agents.setupRuns")
        fake.setupRuns = listOf(setupRun(action = INSTALL, text = "resumed"))
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            fake.setupChange(setupRun(action = INSTALL, state = "failed"))
        }
        fake.drop()
        testScheduler.runCurrent()
        assertTrue(target.run!!.running)
        fake.connect()
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(target.run!!.running)
        assertEquals("resumed", store.tail(setupId())?.text)
    }

    @Test
    fun startReplyForWrongActionGivesNoControl() = runTest {
        prepare()
        start()
        fake.setupStart = setupRun(action = INSTALL)
        testScheduler.runCurrent()
        assertNull(target.run)
        assertFalse(store.owns(setupId()))
    }

    @Test
    fun staleViewCannotReserveSendOrStop() = runTest {
        prepare()
        start(INSTALL)
        testScheduler.runCurrent()
        val old = target
        val run = checkNotNull(old.run)
        store.back()
        store.watch(run)
        store.send(old, run.id, "old")
        store.stop(old, run.id)
        assertFalse(store.sending(run.id))
        assertFalse(store.stopping(run.id))
        store.send(target, run.id, "current")
        store.stop(target, run.id)
        testScheduler.runCurrent()
        assertEquals(
            "current",
            fake.params("agents.setupInput").single().getValue("text").jsonPrimitive.content,
        )
        assertEquals(1, fake.params("agents.setupStop").size)
    }
}
