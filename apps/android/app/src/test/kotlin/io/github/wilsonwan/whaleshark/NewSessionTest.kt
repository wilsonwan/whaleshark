package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun projectEntry(id: String, name: String) =
    FakeMachine.project().changed { put("id", id) }.sessionData { put("name", name) }

internal fun agentEntry(
    id: String,
    state: String = "ready",
    message: String? = null,
    modes: List<String> = emptyList(),
    name: String = "Agent $id",
) = buildJsonObject {
    put("id", id)
    put("name", name)
    put("state", state)
    put("version", JsonNull)
    put("message", message)
    putJsonArray("permissionModes") {
        for (mode in modes) addJsonObject {
            put("mode", mode)
            put("enforcedBy", "agent")
        }
    }
}

internal fun catalogue(vararg agents: JsonObject) = buildJsonObject {
    put("agents", JsonArray(agents.toList()))
}

internal fun settings(mode: String) = buildJsonObject {
    put("kind", "settings")
    put("id", "machine")
    put("seq", 1)
    putJsonObject("data") {
        put("defaultProjectTrust", "ask")
        put("defaultPermissionMode", mode)
    }
}

private fun MachineSessions.choices(): StartChoices {
    val snapshot = link.directory.snapshot.value
    return newSession.choices(snapshot, snapshot.projectList(null))
}

private class AgentReplies(private val fake: FakeMachine, var list: JsonObject) :
    MachineLink by fake {
    override suspend fun callOn(
        connection: Connected,
        method: String,
        params: JsonObject,
    ): JsonObject {
        val reply = fake.callOn(connection, method, params)
        return if (method == "agents.list") list else reply
    }
}

internal object SharingExample {
    const val OFFICE = "00000000-0000-4000-8000-000000000001"
    const val STUDIO = "00000000-0000-4000-8000-000000000002"
    const val CHOOSE = "computerLinks.choose"

    fun computer(name: String, server: String) = buildJsonObject {
        put("id", "server")
        put("seq", 2)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            put("hostName", name)
            put("icon", "")
            put("serverId", server)
        }
    }

    val office =
        listOf(FakeMachine.project("p", sharedKey = "folder:demo"), computer("office", OFFICE))
    val studio =
        listOf(
            FakeMachine.project("copy", "Renamed", sharedKey = "folder:demo"),
            computer("studio", STUDIO),
        )
    val chosen = buildJsonObject {
        put("state", "chosen")
        put("computer", STUDIO)
    }
    val links = buildJsonObject {
        put("hub", OFFICE)
        put("uses", true)
        put("takes", false)
        put("shares", true)
        put("turn", "normal")
        putJsonObject("atOnce") { put("bySize", 2) }
        putJsonArray("to") {}
        putJsonArray("from") {}
        putJsonArray("out") {}
    }
}

class NewSessionTest {
    @Test
    fun preparingFollowsTheDraftAndSendDoesNotWaitForAcknowledgement() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.settings("prepareWorktrees" to JsonPrimitive(true)),
                ),
            )
        fake.features += WORKTREE_PREPARATION
        fake.bases["p"] = PlaceSheetTest.bases(true)
        fake.answers("worktrees.prepare") { buildJsonObject { put("accepted", true) } }
        fake.answers("worktrees.release") { buildJsonObject {} }
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        fun update(text: String) {
            form.edit(text)
            form.prepare(false)
            testScheduler.runCurrent()
        }
        fun requests() = fake.params("worktrees.prepare")
        update("  ")
        form.edit("draft")
        form.prepare(true)
        testScheduler.runCurrent()
        assertTrue(requests().isEmpty())
        update("first")
        update("first words")
        val first = requests().single()
        assertEquals(setOf("project", "base", "preparation"), first.keys)
        form.worktree.choose(Base.Local("faster-search"))
        update("keep writing")
        assertEquals(first["preparation"], fake.params("worktrees.release").single()["preparation"])
        assertEquals(2, requests().size)
        assertNotEquals(first["preparation"], requests().last()["preparation"])
        form.close()
        testScheduler.runCurrent()
        assertEquals(2, fake.params("worktrees.release").size)
        form.open(null)
        testScheduler.runCurrent()
        form.worktree.choose(true)
        val gate = fake.hold("worktrees.prepare")
        update("instant")
        assertTrue(machine.tap())
        testScheduler.runCurrent()
        val sent = fake.params("sessions.start").single().getValue("worktree").jsonObject
        assertEquals(requests().last().getValue("preparation"), sent.getValue("preparation"))
        gate.complete(Unit)
    }

    @Test
    fun preparationNeedsBothTheSettingAndTheFeature() = runTest {
        for (older in listOf(true, false)) {
            val fake =
                FakeMachine(
                    backgroundScope,
                    listOf(
                        FakeMachine.project(),
                        if (older) FakeMachine.settings("prepareWorktrees" to JsonPrimitive(true))
                        else FakeMachine.settings(),
                    ),
                )
            if (!older) fake.features += WORKTREE_PREPARATION
            fake.bases["p"] = PlaceSheetTest.bases(true)
            fake.connect()
            val machine = owner(fake)
            machine.newSession.prepare(false)
            testScheduler.runCurrent()
            assertTrue(fake.params("worktrees.prepare").isEmpty())
            assertTrue(machine.tap())
            testScheduler.runCurrent()
            assertFalse(
                "preparation" in
                    fake.params("sessions.start").single().getValue("worktree").jsonObject
            )
        }
    }

    private inner class PairOfComputers(val scope: TestScope) {
        val office = FakeMachine(scope.backgroundScope, SharingExample.office)
        val studio = FakeMachine(scope.backgroundScope, SharingExample.studio)
        lateinit var here: MachineSessions
        lateinit var there: MachineSessions
        val form
            get() = here.newSession

        suspend fun connect() {
            val drafts = Drafts()
            for (fake in listOf(office, studio)) {
                fake.features = listOf(ComputerLinks.FEATURE, SHARED_PROJECTS)
                fake.answers(SharingExample.CHOOSE) { SharingExample.chosen }
                fake.connect()
            }
            here = scope.owner(office, drafts = drafts)
            there = scope.owner(studio, "studio", drafts)
            there.newSession.edit("leave this alone")
        }

        fun pool(chooser: String = SharingExample.OFFICE): AutomaticStart? {
            val machines = listOf(here, there)
            val folder =
                joinProjects(machines.map { it.machineId to it.link.directory.snapshot.value })
                    .forNewSessions()
                    .first { it.on("office")?.id == "p" }
            val state = ComputerLinks.subscribe().method.result(SharingExample.links)
            return AutomaticStart.forFolder(here, folder, machines) { mapOf(chooser to state) }
        }

        fun start(pool: AutomaticStart = checkNotNull(pool()), retry: Boolean = false) =
            form.start(checkNotNull(here.connection), here.choices(), pool, retry)

        fun noStart() {
            assertTrue(office.params("sessions.start").isEmpty())
            assertTrue(studio.params("sessions.start").isEmpty())
            assertNull(form.pending)
            assertEquals("first", form.draft.text)
            assertEquals("leave this alone", there.newSession.draft.text)
        }
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun waitingKeepsTheSameTicketAndUsesTheChoosersOwnCopy() = runTest {
        val pair = PairOfComputers(this)
        pair.connect()
        var busy = true
        pair.studio.answers(SharingExample.CHOOSE) {
            if (busy)
                buildJsonObject {
                    put("state", "waiting")
                    put("place", 7)
                }
            else SharingExample.chosen
        }
        val pool = checkNotNull(pair.pool(SharingExample.STUDIO))
        assertTrue(pair.start(pool))
        assertNotNull(pair.form.choosing)
        testScheduler.runCurrent()
        assertTrue(pair.form.choosing!!.contains("7"))
        assertFalse(pair.start(pool))
        busy = false
        testScheduler.advanceTimeBy(1000)
        testScheduler.runCurrent()
        val calls = pair.studio.params(SharingExample.CHOOSE)
        assertEquals(2, calls.size)
        assertEquals(calls.first(), calls.last())
        val call = calls.first()
        assertEquals(JsonPrimitive("copy"), call["project"])
        assertEquals(JsonPrimitive("fake"), call["agent"])
        assertEquals(JsonPrimitive(SharingExample.OFFICE), call["hub"])
        assertEquals(
            JsonArray(
                listOf(JsonPrimitive(SharingExample.OFFICE), JsonPrimitive(SharingExample.STUDIO))
            ),
            call["among"],
        )
        java.util.UUID.fromString(call.getValue("ticket").jsonPrimitive.content)
        assertTrue(pair.office.params("sessions.start").isEmpty())
        assertEquals(
            JsonPrimitive("copy"),
            pair.studio.params("sessions.start").single()["project"],
        )
        assertEquals(JsonPrimitive("first"), pair.studio.params("sessions.send").single()["text"])
        assertSame(pair.there, pair.form.startingOn)
        assertNotNull(pair.form.destination)
        assertTrue(pair.form.draft.empty)
        assertEquals("leave this alone", pair.there.newSession.draft.text)
    }

    @Test
    fun aRefusalAnUnknownComputerAndAnArchivedCopyNeverFallBack() = runTest {
        val pair = PairOfComputers(this)
        pair.connect()
        val fake = pair.office
        fake.answers(SharingExample.CHOOSE) {
            buildJsonObject {
                put("state", "none")
                put("message", "This agent is busy.")
            }
        }
        assertTrue(pair.start())
        testScheduler.runCurrent()
        assertEquals("This agent is busy.", pair.form.failure)
        pair.noStart()
        fake.failNext(SharingExample.CHOOSE, "invalid", "Try later.")
        assertTrue(pair.start())
        testScheduler.runCurrent()
        assertEquals("Try later.", pair.form.failure)
        pair.noStart()
        fake.answers(SharingExample.CHOOSE) {
            SharingExample.chosen.changed {
                put("computer", "00000000-0000-4000-8000-000000000003")
            }
        }
        assertTrue(pair.start())
        testScheduler.runCurrent()
        assertEquals(STALE_COMPUTER, pair.form.failure)
        pair.noStart()
        fake.answers(SharingExample.CHOOSE) { SharingExample.chosen }
        val gate = fake.hold(SharingExample.CHOOSE)
        assertTrue(pair.start())
        testScheduler.runCurrent()
        pair.studio.change(FakeMachine.project("copy", sharedKey = "folder:demo", archived = true))
        gate.complete(Unit)
        testScheduler.runCurrent()
        pair.noStart()
        assertNull(pair.pool(SharingExample.STUDIO))
        pair.studio.change(FakeMachine.project("copy"))
        testScheduler.runCurrent()
        assertNull(pair.pool(SharingExample.STUDIO))
        assertEquals(4, fake.params(SharingExample.CHOOSE).map { it["ticket"] }.distinct().size)
    }

    @Test
    fun stopLeavingAndDisconnectIgnoreLateReplies() = runTest {
        for (action in listOf("stop", "leave", "disconnect", "change")) {
            val pair = PairOfComputers(this)
            pair.connect()
            val gate = pair.office.hold(SharingExample.CHOOSE)
            assertTrue(pair.start())
            testScheduler.runCurrent()
            when (action) {
                "stop" -> pair.form.stopWaiting()
                "leave" -> pair.form.close()
                "disconnect" -> pair.studio.drop()
                "change" -> pair.form.nameComputer(true)
            }
            testScheduler.runCurrent()
            gate.complete(Unit)
            testScheduler.runCurrent()
            pair.noStart()
            if (action == "disconnect") assertEquals(STALE_COMPUTER, pair.form.failure)
        }
    }

    @Test
    fun automaticKeepsModelSpeedModeAndBranchAndRetriesOnTheSameComputer() = runTest {
        val pair = PairOfComputers(this)
        pair.office.agents = catalogue(capable("fake", "models"))
        pair.office.models["fake"] = listing(model("b", "high").changed { put("fast", true) })
        pair.office.bases["p"] = PlaceSheetTest.bases(true)
        pair.connect()
        val form = pair.form
        val sent = pair.here.choices()
        form.chooseModel(
            pair.here.connection!!,
            "fake",
            sent.choice,
            ModelChoice("b", "high", fast = true),
        )
        form.chooseMode(sent.agent!!, PermissionMode.ASK)
        pair.studio.failNext("sessions.start", "fetch_failed", "Could not fetch")
        assertTrue(pair.start())
        testScheduler.runCurrent()
        assertTrue(form.fetchFailed)
        form.worktree.skipFetch()
        assertTrue(pair.start(retry = true))
        testScheduler.runCurrent()
        assertEquals(1, pair.office.params(SharingExample.CHOOSE).size)
        val starts = pair.studio.params("sessions.start")
        assertEquals(2, starts.size)
        for ((index, start) in starts.withIndex()) {
            assertEquals(JsonPrimitive("b"), start["model"])
            assertEquals(JsonPrimitive("high"), start["thinkingLevel"])
            assertEquals(JsonPrimitive(true), start["fast"])
            assertEquals(JsonPrimitive("ask"), start["mode"])
            assertEquals(
                PlaceSheetTest.remote("main", fetch = index == 0),
                start.getValue("worktree").jsonObject["base"],
            )
        }
        assertEquals(1, pair.studio.params("sessions.send").size)
    }

    @Test
    fun changingTheMessageAfterAFetchFailureAsksAgain() = runTest {
        val pair = PairOfComputers(this)
        pair.office.bases["p"] = PlaceSheetTest.bases(true)
        pair.connect()
        pair.studio.failNext("sessions.start", "fetch_failed", "Could not fetch")
        assertTrue(pair.start())
        testScheduler.runCurrent()
        pair.form.edit("different work")
        pair.form.worktree.skipFetch()
        pair.office.answers(SharingExample.CHOOSE) {
            SharingExample.chosen.changed { put("computer", SharingExample.OFFICE) }
        }
        assertTrue(pair.start(retry = true))
        testScheduler.runCurrent()
        assertEquals(2, pair.office.params(SharingExample.CHOOSE).size)
        assertEquals(
            JsonPrimitive("different work"),
            pair.office.params("sessions.send").single()["text"],
        )
        assertTrue(pair.studio.params("sessions.send").isEmpty())
    }

    @Test
    fun theFirstMessageIsRecoveredOnTheDestinationAndALostStartIsNamed() = runTest {
        val pair = PairOfComputers(this)
        pair.connect()
        pair.studio.failNext("sessions.send", "invalid", "Message refused")
        assertTrue(pair.start())
        testScheduler.runCurrent()
        pair.there.selected.value = checkNotNull(pair.form.destination)
        testScheduler.runCurrent()
        assertEquals("first", pair.there.composer!!.draft.text)
        assertEquals("Message refused", pair.there.composer!!.failure)
        assertEquals("leave this alone", pair.there.newSession.draft.text)
        val lost = PairOfComputers(this)
        lost.connect()
        val gate = lost.studio.hold("sessions.start")
        assertTrue(lost.start())
        testScheduler.runCurrent()
        lost.studio.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(lost.form.failure!!.contains("studio"))
        assertNull(lost.form.destination)
        assertEquals("first", lost.form.draft.text)
        assertTrue(lost.studio.params("sessions.send").isEmpty())
    }

    @Test
    fun onlyPortableRequestsCanBeShared() = runTest {
        val pair = PairOfComputers(this)
        pair.connect()
        val sent = pair.here.choices()
        assertTrue(sent.canShare())
        assertFalse(sent.copy(project = ProjectChoice(NO_FOLDER, "No folder", 0)).canShare())
        assertFalse(sent.copy(choice = ModelChoice(ultracode = true)).canShare())
        assertFalse(sent.copy(base = Base.Current).canShare())
        assertFalse(sent.copy(base = Base.Local("local")).canShare())
        val file = Attachment("a", AttachmentKind.FILE, "log", 123, null)
        assertFalse(sent.copy(draft = Draft(attachments = listOf(file))).canShare())
        for (pull in listOf(false, true)) {
            assertTrue(pair.form.propose("p", "Work on it", StartedFrom(pull, 2)))
            testScheduler.runCurrent()
            assertFalse(pair.form.mayShare(pair.here.choices()))
        }
    }

    @Test
    fun folderChoicesFollowLiveChangesWithoutLosingTheDraftOrPreferredAgent() = runTest {
        fun folder(one: Boolean? = null, two: Boolean? = null) =
            FakeMachine.project().sessionData {
                putJsonObject("startAgent") {
                    put("agent", "one")
                    put("model", JsonNull)
                    put("thinkingLevel", JsonNull)
                    put("fast", false)
                }
                putJsonObject("agentOverrides") {
                    if (one != null) put("one", one)
                    if (two != null) put("two", two)
                }
            }
        val saved = buildJsonObject { putJsonObject("two") { put("off", true) } }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    folder(),
                    projectEntry("q", "Other"),
                    FakeMachine.settings("agentPreferences" to saved),
                ),
                agents = catalogue(agentEntry("one"), agentEntry("two")),
            )
        fake.features = listOf(FOLDER_AGENTS)
        fake.connect()
        val machine = owner(fake)
        machine.newSession.chooseProject("p")
        assertEquals("one", machine.choices().agent?.id)
        fake.change(folder(false, true))
        testScheduler.runCurrent()
        assertEquals("two", machine.choices().agent?.id)
        machine.newSession.chooseProject("q")
        assertEquals("one", machine.choices().agent?.id)
        machine.newSession.chooseProject("p")
        fake.change(folder(false))
        testScheduler.runCurrent()
        assertNull(machine.choices().agent)
        assertFalse(machine.newSession.start(machine.connection!!, machine.choices()))
        assertEquals("first", machine.choices().draft.text)
        fake.change(folder())
        testScheduler.runCurrent()
        assertEquals("one", machine.choices().agent?.id)
        assertEquals("first", machine.choices().draft.text)
    }

    @Test
    fun customAgentStartsWithTheChosenModelLevelAndMode() = runTest {
        val id = "acp123"
        val agent =
            agentEntry(id, modes = listOf("auto", "ask")).changed {
                putJsonObject("capabilities") { put("models", true) }
                putJsonObject("acp") {
                    putJsonArray("auth") {
                        addJsonObject {
                            put("id", "device")
                            put("name", "Device code")
                        }
                    }
                }
            }
        val fake = FakeMachine(backgroundScope, agents = catalogue(agent))
        fake.models[id] = fullList
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        form.chooseModelOf(id, "b")
        testScheduler.runCurrent()
        form.chooseModel(
            machine.connection!!,
            id,
            machine.choices().choice,
            ModelChoice("b", "high"),
        )
        val chosen = machine.choices().agent!!
        assertEquals(AcpDetails(listOf(AcpAuthentication("device", "Device code"))), chosen.acp)
        form.chooseMode(chosen, PermissionMode.ASK)
        assertTrue(machine.tap())
        testScheduler.runCurrent()
        val start = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive(id), start["agent"])
        assertEquals(JsonPrimitive("b"), start["model"])
        assertEquals(JsonPrimitive("high"), start["thinkingLevel"])
        assertEquals(JsonPrimitive("ask"), start["mode"])
    }

    @Test
    fun aNewModelKeepsOnlyTheDraftChoicesItOffers() = runTest {
        val id = "acpink"
        val agent =
            capable(id, "models").changed {
                putJsonObject("acp") { putJsonArray("auth") {} }
            }
        val fake = FakeMachine(backgroundScope, agents = catalogue(agent))
        fake.features += listOf(CUSTOM_ACP, ACP_OFFERS)
        fake.models[id] = fullList
        fake.answers("agents.acpOffers") {
            Json.parseToJsonElement(
                    """{"auth":[],"known":true,"commands":[],"options":[{"id":"profile","name":"Profile","currentValue":"one","choices":[{"value":"one","name":"Reader"},{"value":"two","name":"Poet"}]}]}"""
                )
                .jsonObject
        }
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        form.chooseModelOf(id, "a")
        testScheduler.runCurrent()
        val controls = checkNotNull(form.acpControls(machine.choices().agent, machine.connection))
        controls.choose(mapOf("ink" to "green", "profile" to "two"))
        form.chooseModelOf(id, "b")
        testScheduler.runCurrent()
        assertTrue(machine.tap())
        testScheduler.runCurrent()
        val start = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("b"), start["model"])
        assertEquals(
            Json.parseToJsonElement("""[{"id":"profile","value":"two"}]"""),
            start["acpOptions"],
        )
    }

    @Test
    fun returningToTheSameModelRestoresEffortButAnotherModelStartsFresh() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                agents = catalogue(capable("one", "models"), capable("two", "models")),
            )
        fake.models["one"] = fullList
        fake.models["two"] = fullList
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        form.chooseModelOf("one", "b")
        testScheduler.runCurrent()
        val choice = ModelChoice("b", "high")
        form.chooseModel(machine.connection!!, "one", machine.choices().choice, choice)
        assertEquals(choice, machine.choices().choice)
        form.chooseModelOf("two", "a")
        form.chooseModelOf("one", "b")
        assertEquals(choice, machine.choices().choice)
        form.chooseModelOf("two", "a")
        form.chooseModelOf("one", "c")
        assertEquals(ModelChoice("c"), machine.choices().choice)
    }

    @Test
    fun noFolderNeedsTheFeatureAndHasNoBranch() = runTest {
        for (offered in listOf(false, true)) {
            val fake = FakeMachine(backgroundScope)
            if (offered) fake.features = listOf(NO_FOLDER)
            fake.connect()
            val machine = owner(fake)
            machine.newSession.chooseProject(NO_FOLDER)
            assertEquals(offered, machine.choices().project?.id == NO_FOLDER)
            if (offered) {
                assertNull(machine.choices().base)
                assertTrue(machine.tap())
                testScheduler.runCurrent()
                assertEquals(
                    JsonPrimitive(NO_FOLDER),
                    fake.params("sessions.start").single()["project"],
                )
                assertEquals(1, fake.params("sessions.send").size)
            }
        }
    }

    private fun TestScope.owner(
        link: MachineLink,
        name: String = "office",
        drafts: Drafts = Drafts(),
    ) =
        MachineSessions(
                link,
                name,
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                drafts = drafts,
            )
            .also {
                it.newSession.open(null)
                testScheduler.runCurrent()
                it.newSession.edit("first")
            }

    private fun MachineSessions.tap(choices: StartChoices = choices()) =
        newSession.start(checkNotNull(connection), choices)

    @Test
    fun openingInAFolderMovesAnEditableCloneDraftButRestoringDoesNot() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        machine.clones.write("clone", "Tables")
        val incoming = checkNotNull(machine.clones.incoming)
        incoming.receive(null)
        form.close()
        form.restore("p")
        assertSame(incoming, machine.clones.incoming)
        form.close()
        form.open("p")
        testScheduler.runCurrent()
        assertNull(machine.clones.incoming)
        assertEquals("p", machine.choices().project?.id)
        assertEquals("first", form.draft.text)
    }

    @Test
    fun aFirstMessageCanBeAPastedFile() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val machine = owner(fake)
        val input = machine.newSession.input
        input.change(TextFieldValue(""))
        val long = "text".repeat(1251)
        input.type(TextFieldValue(long, TextRange(long.length)))
        testScheduler.runCurrent()
        assertEquals("", input.draft.text)
        assertArrayEquals(long.encodeToByteArray(), fake.uploaded.single())
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(
            "upload-1",
            fake
                .params("sessions.send")
                .single()
                .getValue("attachments")
                .jsonArray
                .single()
                .jsonPrimitive
                .content,
        )
    }

    @Test
    fun modeUsesTheHighestOfferAtOrBelowTheDefaultAndNeverALooserOne() {
        val offers =
            listOf(PermissionMode.ACCEPT_EDITS, PermissionMode.FULL_ACCESS).map {
                OfferedMode(it, ModeEnforcer.AGENT)
            }
        assertNull(startingMode(offers, "ask"))
        for (mode in listOf("accept-edits", "auto")) assertEquals(
            PermissionMode.ACCEPT_EDITS,
            startingMode(offers, mode),
        )
        for (mode in listOf("full-access", "new", null)) assertEquals(
            PermissionMode.FULL_ACCESS,
            startingMode(offers, mode),
        )
        assertNull(startingMode(emptyList(), null))
    }

    @Test
    fun theChosenModeHoldsUntilItsDefaultChangesAndNeverTurnsLooser() = runTest {
        val first = agentEntry("one", modes = listOf("full-access", "ask", "accept-edits"))
        val second = agentEntry("two", modes = listOf("ask", "auto"))
        val list = catalogue(first, second)
        val fake = FakeMachine(backgroundScope, agents = list)
        fake.connect()
        val replies = AgentReplies(fake, list)
        val machine = owner(replies)
        val form = machine.newSession
        fun mode() = machine.choices().mode
        fun refresh(vararg entries: JsonObject) {
            replies.list = catalogue(*entries)
            machine.agents.refresh(machine.connection!!)
            testScheduler.runCurrent()
        }
        assertEquals(PermissionMode.FULL_ACCESS, mode())
        fake.change(settings("auto"))
        assertEquals(PermissionMode.ACCEPT_EDITS, mode())
        form.chooseMode(machine.choices().agent!!, PermissionMode.ASK)
        assertEquals(PermissionMode.ASK, mode())
        fake.change(settings("full-access"))
        assertEquals(PermissionMode.FULL_ACCESS, mode())
        form.chooseMode(machine.choices().agent!!, PermissionMode.ASK)
        refresh(agentEntry("one", modes = listOf("accept-edits")), second)
        assertNull(mode())
        assertEquals(
            "Agent one does not offer Ask for everything. Choose a permission level to start.",
            machine.choices().modeProblem,
        )
        machine.tap()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        refresh(first, second)
        assertEquals(PermissionMode.ASK, mode())
        form.chooseMode(machine.choices().agent!!, PermissionMode.FULL_ACCESS)
        val old = machine.choices()
        form.chooseModelOf("two", null)
        assertEquals(PermissionMode.AUTO, mode())
        form.chooseMode(old.agent!!, PermissionMode.ASK)
        assertEquals(PermissionMode.AUTO, mode())
        machine.tap(old)
        form.open(null)
        testScheduler.runCurrent()
        assertEquals("two", machine.choices().agent?.id)
        refresh(first, agentEntry("two", "signed-out"))
        assertEquals("one", machine.choices().agent?.id)
        form.chooseModelOf("two", null)
        assertEquals("one", machine.choices().agent?.id)
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun anInstalledAgentStaysOfferedForANewSession() = runTest {
        val installed =
            agentEntry("one", modes = listOf("ask")).changed { put("signInUnknown", true) }
        val list = catalogue(installed)
        val fake = FakeMachine(backgroundScope, agents = list)
        fake.connect()
        val machine = owner(fake)
        assertEquals("one", machine.choices().agent?.id)
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
    }

    @Test
    fun switchingEitherWayAtCapacityKeepsEveryOtherDraft() = runTest {
        val drafts = Drafts()
        suspend fun form(name: String) =
            owner(FakeMachine(backgroundScope).also { it.connect() }, name, drafts).newSession
        val a = form("a")
        val b = form("b")
        a.edit("")
        b.edit("")
        val keys = List(MOST_DRAFTS - 1) { DraftKey("a", "session-$it") }
        for (key in keys) drafts[key] = Draft("keep")
        b.edit("move")
        b.exchangeText(a, "a")
        assertEquals("move", a.draft.text)
        assertTrue(b.draft.empty)
        for (key in keys) assertEquals("keep", drafts[key].text)
        b.exchangeText(a, "a")
        assertEquals("move", b.draft.text)
        assertTrue(a.draft.empty)
        for (key in keys) assertEquals("keep", drafts[key].text)
        b.draft = Draft("move", chips = listOf(UploadChip(picked("photo"))))
        a.exchangeText(b, "b")
        assertEquals("move", b.draft.text)
        assertEquals("photo", b.draft.chips.single().name)
        assertTrue(a.draft.empty)
        for (key in keys) assertEquals("keep", drafts[key].text)
    }

    @Test
    fun aLargePasteComesBackAfterSwitchingComputersTwice() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val first = owner(fake).newSession
        val second = owner(FakeMachine(backgroundScope).also { it.connect() }).newSession
        first.edit("")
        second.edit("")
        val text = "a".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH + 1)
        first.input.type(TextFieldValue(text, TextRange(text.length)))
        first.input.putIn(first.input.draft.chips.single())
        assertEquals(text, first.input.draft.text)
        second.exchangeText(first, "office")
        assertEquals(text.length, second.input.draft.text.length)
        assertFalse(second.input.draft.sendable)
        first.exchangeText(second, "home")
        assertEquals(text, first.input.draft.text)
        assertTrue(second.input.draft.empty)
    }

    @Test
    fun aWaitingMessageStaysOnItsComputerWhenAnotherFolderOpens() = runTest {
        val first = owner(FakeMachine(backgroundScope).also { it.connect() })
        val other = owner(FakeMachine(backgroundScope).also { it.connect() }, "home").newSession
        other.edit("another draft")
        first.clones.write("clone", "Tables")
        val incoming = checkNotNull(first.clones.incoming)
        assertTrue(incoming.send(first.choices()))
        other.exchangeText(first.newSession, "office")
        assertEquals("first", first.newSession.draft.text)
        assertEquals("another draft", other.draft.text)
        assertSame(first.newSession.draft, incoming.waiting?.draft)
    }

    @Test
    fun aBoxThatCannotAcceptTheTextLeavesItOnTheFirstComputer() = runTest {
        val first = owner(FakeMachine(backgroundScope).also { it.connect() }).newSession
        val other = owner(FakeMachine(backgroundScope).also { it.connect() })
        other.newSession.edit("")
        val key = DraftKey(other.machineId, null)
        assertTrue(other.drafts.reserve(key))
        other.newSession.exchangeText(first, "office")
        assertEquals("first", first.input.draft.text)
        other.drafts.release(key, null)
    }

    @Test
    fun theTypedTextMovesToAnotherConnectionAndNothingIsLost() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val first = owner(fake).newSession
        val second = owner(FakeMachine(backgroundScope).also { it.connect() }).newSession
        first.edit("write the guide")
        second.exchangeText(first, "office")
        assertEquals("write the guide", second.input.draft.text)
        assertEquals("first", first.input.draft.text)
        assertTrue(second.input.attachmentErrors.isEmpty())
        first.edit("another idea")
        first.input.add(picked("photo"))
        second.exchangeText(first, "office")
        assertEquals("another idea", second.input.draft.text)
        assertEquals("write the guide", first.input.draft.text)
        assertEquals(listOf("photo"), first.input.draft.chips.map { it.name })
        assertEquals(
            "The attachments stay on office. Add them here again.",
            second.input.attachmentErrors.single(),
        )
    }

    @Test
    fun archivedFoldersCannotWinTheFilterTheRememberedChoiceOrRecency() = runTest {
        val entries =
            listOf(
                FakeMachine.project("a", "Atlas", "/a", archived = true),
                FakeMachine.project("b", "Beta", "/b"),
                FakeMachine.project("c", "Coast", "/c"),
                FakeMachine.session("latest", "a").sessionData { put("lastActivity", 9000) },
                FakeMachine.session("earlier", "c").sessionData { put("lastActivity", 5000) },
            )
        val fake = FakeMachine(backgroundScope, entries)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        assertEquals("c", machine.choices().project?.id)
        form.edit("")
        form.lastProject = "a"
        form.startIn("a")
        form.open("a")
        form.chooseProject("a")
        assertEquals("c", machine.choices().project?.id)
        assertFalse(form.propose("a", "Open the issue"))
        val snapshot = fake.directory.snapshot.value
        assertEquals("a", snapshot.projectList("a").chosen.id)
        assertEquals("Atlas", snapshot.sessions().first { it.id == "latest" }.project)
    }

    @Test
    fun bringingAFolderBackKeepsTheIssueOnItsDraft() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        form.edit("")
        assertTrue(form.propose("p", "Review", StartedFrom(false, 41)))
        testScheduler.runCurrent()
        fake.change(FakeMachine.project(archived = true))
        testScheduler.runCurrent()
        assertNull(machine.choices().project)
        assertFalse(machine.tap())
        fake.change(FakeMachine.project())
        testScheduler.runCurrent()
        assertEquals("p", machine.choices().project?.id)
        assertEquals("Review", form.draft.text)
        assertTrue(machine.tap())
        testScheduler.runCurrent()
        val start = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive(41), start.getValue("from").jsonObject["number"])
    }

    @Test
    fun anArchiveOnAnotherDeviceKeepsTheDraftAndFileUntilAnExplicitChoice() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val machine = owner(fake)
        val form = machine.newSession
        fake.change(FakeMachine.project("q", "Other", "/other"))
        form.input.add(picked("photo"))
        testScheduler.runCurrent()
        val before = machine.choices()
        assertEquals("p", before.project?.id)
        fake.change(FakeMachine.project(archived = true))
        assertFalse(machine.tap(before))
        testScheduler.runCurrent()
        assertNull(machine.choices().project)
        assertFalse(machine.tap())
        assertEquals("first", form.draft.text)
        assertEquals(listOf("photo"), form.draft.chips.map { it.name })
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.change(FakeMachine.project())
        testScheduler.runCurrent()
        assertEquals("p", machine.choices().project?.id)
        fake.change(FakeMachine.project(archived = true))
        testScheduler.runCurrent()
        form.chooseProject("q")
        testScheduler.runCurrent()
        assertTrue(machine.tap())
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("q"), fake.params("sessions.start").single()["project"])
        val sent = fake.params("sessions.send").single()
        assertEquals(JsonPrimitive("first"), sent["text"])
        assertEquals(JsonArray(listOf(JsonPrimitive("upload-1"))), sent["attachments"])
    }

    @Test
    fun projectsPreferTheFilterThenTheLastConversationThenTheNewestSession() = runTest {
        val entries =
            listOf(
                projectEntry("b", "Same"),
                projectEntry("a", "same"),
                FakeMachine.session("s", "b"),
                FakeMachine.session("newest", "a").sessionData { put("lastActivity", 9000) },
            )
        val agents = catalogue(agentEntry("z"), agentEntry("a"))
        val fake = FakeMachine(backgroundScope, entries, agents = agents)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        assertEquals("a", machine.choices().project?.id)
        machine.selected.value = "s"
        testScheduler.runCurrent()
        machine.selected.value = null
        form.edit("")
        form.open(null)
        assertEquals("b", machine.choices().project?.id)
        form.open("a")
        assertEquals("a", machine.choices().project?.id)
        form.chooseModelOf("a", null)
        val other = FakeMachine(backgroundScope, entries, agents = agents)
        other.connect()
        val second = owner(other)
        assertEquals("a", second.choices().project?.id)
        assertEquals("z", second.choices().agent?.id)
        val old = machine.choices()
        form.edit("go")
        form.chooseProject("b")
        fake.change(projectEntry("b", "🦈".repeat(100)))
        assertEquals("🦈".repeat(100), machine.choices().project?.name)
        machine.tap(old)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(
            buildJsonObject {
                put("project", "b")
                put("agent", "a")
            },
            fake.params("sessions.start").single(),
        )
        assertTrue(fake.params("sessions.setMode").isEmpty())
    }

    @Test
    fun staleAndInvalidTapsNeverCreateEvenBeforeTheUiCatchesUp() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        val old = machine.choices()
        fake.change(settings("ask"))
        machine.tap(old)
        machine.tap(old.copy(project = null))
        machine.tap(old.copy(agent = null))
        machine.tap(old.copy(mode = null))
        val stale = machine.choices()
        val maximum = "🦈".repeat(100000)
        for (text in listOf("", "\t\n\ufeff\u00a0", "use 🔒TOKEN", "valid", maximum + "!")) {
            form.edit(text)
            if (text != "valid") machine.tap()
            assertNull(form.pending)
        }
        machine.tap(stale)
        assertEquals("valid", machine.choices().draft.text)
        form.edit(maximum)
        val source = machine.connection!!
        val gate = fake.hold("agents.list")
        form.open(null)
        machine.tap()
        testScheduler.runCurrent()
        machine.tap()
        fake.drop()
        form.start(source, machine.choices())
        fake.connect()
        gate.complete(Unit)
        testScheduler.runCurrent()
        form.start(source, machine.choices())
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(JsonPrimitive(maximum), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun refusalsRefreshOnlyTheListAndALostStartNeverInfersAnId() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        for (code in listOf("agent_unavailable", "unknown_agent", "mode_unavailable")) {
            val reads = fake.params("agents.list").size
            fake.failNext("sessions.start", code, "try later")
            machine.tap()
            testScheduler.runCurrent()
            assertEquals("try later", form.failure)
            assertEquals("first", machine.choices().draft.text)
            assertEquals(reads + 1, fake.params("agents.list").size)
        }
        val gate = fake.hold("sessions.start")
        machine.tap()
        testScheduler.runCurrent()
        assertTrue(EntityKey("session", "s-3") in fake.directory.snapshot.value.entities)
        fake.drop()
        fake.connect()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(
            "The session may have been created. Check the session list before starting again.",
            form.failure,
        )
        assertEquals("first", machine.choices().draft.text)
        assertNull(form.destination)
        assertEquals(4, fake.params("sessions.start").size)
        assertTrue(fake.params("sessions.send").isEmpty())
        assertTrue(fake.params("timeline.subscribe").isEmpty())
    }

    @Test
    fun disconnectAfterCreationMovesTheDraftWithoutSending() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine =
            owner(
                object : MachineLink by fake {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        val reply = fake.callOn(connection, method, params)
                        if (method == "sessions.start") fake.drop()
                        return reply
                    }
                }
            )
        machine.tap()
        testScheduler.runCurrent()
        assertEquals("s-3", machine.newSession.destination)
        assertEquals("", machine.choices().draft.text)
        machine.selected.value = "s-3"
        testScheduler.runCurrent()
        assertEquals("first", machine.composer!!.draft.text)
        assertEquals("Not connected to office.", machine.composer!!.failure)
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun expiredPasteCanRetryAfterTheFirstSendFails() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val machine = owner(fake)
        val input = machine.newSession.input
        input.edit("Explain")
        input.add(pastedFile("x".repeat(5001)))
        testScheduler.runCurrent()
        fake.failNext("sessions.send", "not_found", "No attachment has the id \"upload-1\"")
        machine.tap()
        testScheduler.runCurrent()
        val back = machine.drafts[DraftKey(machine.machineId, "s-3")]
        assertTrue(back.chips.single().state is ChipState.Failed)
        assertFalse(back.sendable)
    }

    @Test
    fun firstSendMovesTheSubmittedAttachmentsOnlyAfterCreation() = runTest {
        for (occupied in listOf(true, false)) {
            val fake = FakeMachine(backgroundScope)
            fake.connect()
            fake.capabilities("files")
            val machine = owner(fake)
            val input = machine.newSession.input
            val upload = fake.hold("attachments.upload")
            input.add(picked("first"), picked("second"))
            machine.tap()
            testScheduler.runCurrent()
            assertTrue(fake.params("sessions.start").isEmpty())
            upload.complete(Unit)
            testScheduler.runCurrent()
            val sent = input.draft
            val gate = fake.hold("sessions.send")
            fake.failNext("sessions.send", "not_found", "Attach again.")
            repeat(2) { machine.tap() }
            testScheduler.runCurrent()
            val params = fake.params("sessions.start").single()
            assertFalse("text" in params)
            assertFalse("attachments" in params)
            assertEquals(
                sendMessage("s-3", "first", attachments = listOf("upload-1", "upload-2")).params,
                fake.params("sessions.send").single(),
            )
            input.remove(sent, sent.chips.first())
            input.edit("ignored")
            assertSame(sent, input.draft)
            val destination = DraftKey(machine.machineId, "s-3")
            val other =
                Draft(attachments = listOf(Attachment("old", AttachmentKind.FILE, "file", 1, null)))
            if (occupied) machine.drafts[destination] = other
            gate.complete(Unit)
            testScheduler.runCurrent()
            if (occupied) {
                assertSame(sent, input.draft)
                assertSame(other, machine.drafts[destination])
                assertTrue(machine.newSession.failure!!.contains("still in Start a session"))
            } else {
                assertTrue(input.draft.empty)
                assertSame(sent, machine.drafts[destination])
            }
        }
    }

    @Test
    fun startRefusalAndLostReplyKeepChipsAndInvalidatePendingPicks() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val machine = owner(fake)
        val input = machine.newSession.input
        input.edit("")
        input.add(picked("only"))
        testScheduler.runCurrent()
        val sent = input.draft
        val target = input.attachmentTarget()!!
        fake.failNext("sessions.start", "internal", "later")
        machine.tap()
        testScheduler.runCurrent()
        assertFalse(input.current(target))
        assertSame(sent, input.draft)
        val gate = fake.hold("sessions.start")
        machine.tap()
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        gate.complete(Unit)
        fake.connect()
        testScheduler.runCurrent()
        assertSame(sent, input.draft)
        assertEquals(2, fake.params("sessions.start").size)
        assertTrue(fake.params("sessions.send").isEmpty())
        assertEquals(1, fake.params("attachments.upload").size)
    }

    @Test
    fun aLostSendIsNotRepeatedAndLeavesEachDraftAlone() = runTest {
        val chips = listOf(Attachment("a", AttachmentKind.FILE, "log", 123, null))
        val cases =
            listOf(Draft() to false, Draft("existing") to true, Draft(attachments = chips) to true)
        for ((existing, occupied) in cases) {
            val fake = FakeMachine(backgroundScope)
            fake.connect()
            val machine = owner(fake)
            val gate = fake.hold("sessions.send")
            machine.tap()
            testScheduler.runCurrent()
            machine.selected.value = "s-3"
            testScheduler.runCurrent()
            if (occupied) machine.composer!!.draft = existing
            fake.drop()
            testScheduler.runCurrent()
            gate.complete(Unit)
            fake.connect()
            testScheduler.runCurrent()
            assertEquals("s-3", machine.newSession.destination)
            val composer = machine.composer!!
            assertEquals(if (occupied) existing.text else "", composer.draft.text)
            assertEquals(existing.attachments, composer.draft.attachments)
            assertEquals("", machine.choices().draft.text)
            assertNull(composer.failure)
            val message = composer.held.rows(emptyList()).single()
            assertEquals("first", message.text)
            assertEquals(UnsentState.UNSURE, message.state)
            assertEquals(1, fake.params("sessions.start").size)
            assertEquals(1, fake.params("sessions.send").size)
        }
    }

    @Test
    fun onlyTheReturnedIdOrAFreshDirectoryCanEndTheWait() = runTest {
        for (missing in listOf(true, false)) {
            val fake = FakeMachine(backgroundScope)
            fake.connect()
            val visible = FakeMachine(backgroundScope)
            visible.connect()
            val machine =
                owner(
                    object : MachineLink by fake {
                        override val directory = visible.directory
                    }
                )
            machine.tap()
            testScheduler.runCurrent()
            visible.change(FakeMachine.session("unrelated"))
            testScheduler.runCurrent()
            assertNotNull(machine.newSession.pending)
            assertNull(machine.newSession.destination)
            if (missing) {
                fake.drop()
                testScheduler.runCurrent()
                assertNotNull(machine.newSession.pending)
                fake.connect()
                testScheduler.runCurrent()
                assertEquals("first", machine.choices().draft.text)
                assertTrue(machine.newSession.failure!!.contains("missing"))
                assertNull(machine.newSession.destination)
            } else {
                visible.change(FakeMachine.session("s-3"))
                testScheduler.runCurrent()
                assertEquals("s-3", machine.newSession.destination)
                assertEquals("", machine.choices().draft.text)
            }
            assertNull(machine.newSession.pending)
            assertEquals(1, fake.params("sessions.start").size)
            assertEquals(1, fake.params("sessions.send").size)
        }
    }

    @Test
    fun theFullCatalogueUsesProtocolBoundsAndAnEmptyOneCannotStart() = runTest {
        val long = "🦈".repeat(1024)
        val modes = List(64) { "ask" }
        val maximum =
            Array(64) { i ->
                agentEntry("a$i", if (i == 63) "ready" else "missing", long, modes, long)
            }
        val fake = FakeMachine(backgroundScope, agents = catalogue(*maximum))
        fake.connect()
        val machine = owner(fake)
        assertEquals(64, machine.agents.cached.size)
        assertEquals("a63", machine.choices().agent?.id)
        assertEquals(long, machine.agents.name("a63"))
        assertEquals(long, machine.agents.cached.first().message)
        assertEquals(64, machine.choices().agent!!.permissionModes.size)
        assertEquals(PermissionMode.ASK, machine.choices().mode)
        for (invalid in
            listOf(
                catalogue(*maximum, agentEntry("extra")),
                catalogue(agentEntry("a", modes = modes + "ask")),
                catalogue(agentEntry("a", name = long + "!")),
                catalogue(agentEntry("a", message = long + "!")),
            )) {
            assertTrue(runCatching { SessionMethods.agents.result(invalid) }.isFailure)
        }
        val empty = FakeMachine(backgroundScope, agents = catalogue())
        empty.connect()
        val other = owner(empty)
        assertNull(other.choices().agent)
        other.tap()
        testScheduler.runCurrent()
        assertTrue(empty.params("sessions.start").isEmpty())
    }

    @Test
    fun theFirstFolderAddedReplacesNoFolderUnlessItWasChosenOrAMessageWasBegun() = runTest {
        for (text in listOf("", "first")) for (chosen in listOf(false, true)) {
            val fake = FakeMachine(backgroundScope)
            fake.features = listOf(NO_FOLDER)
            fake.connect()
            val form = owner(fake).newSession
            form.edit("")
            val empty = snapshot()
            form.open(null)
            form.updateDirectory(empty)
            fun project(at: DirectorySnapshot) = form.choices(at, at.projectList(null)).project?.id
            if (chosen) form.chooseProject(NO_FOLDER)
            assertEquals(NO_FOLDER, project(empty))
            form.edit(text)
            val added = snapshot("a" to EntityData.Project("Same", "/test", null))
            form.updateDirectory(added)
            val stays = chosen || text.isNotEmpty()
            assertEquals(if (stays) NO_FOLDER else "a", project(added))
        }
    }

    @Test
    fun anEmptyDraftFallsBackWhenNoFolderIsNoLongerOffered() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features = listOf(NO_FOLDER)
        fake.connect()
        val machine = owner(fake)
        machine.newSession.edit("")
        machine.newSession.chooseProject(NO_FOLDER)
        fake.drop()
        testScheduler.runCurrent()
        assertEquals(NO_FOLDER, machine.choices().project?.id)
        fake.features = emptyList()
        fake.connect()
        testScheduler.runCurrent()
        assertEquals("p", machine.choices().project?.id)
    }

    @Test
    fun clearingADraftAfterRemovalSelectsTheFirstRemainingFolder() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        fake.change(projectEntry("q", "Other"))
        testScheduler.runCurrent()
        form.chooseProject("q")
        fake.removeProject("q")
        testScheduler.runCurrent()
        assertNull(machine.choices().project)
        assertEquals(Origin("q"), machine.drafts.origin(DraftKey("office", null)))
        form.edit("")
        form.edit("next")
        testScheduler.runCurrent()
        assertEquals("p", machine.choices().project?.id)
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("p"), fake.params("sessions.start").single()["project"])
    }

    @Test
    fun aResetKeepsTheTextWithNoFolders() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        val empty = snapshot()
        form.updateDirectory(empty)
        val choice = form.choices(empty, empty.projectList(null))
        assertNull(choice.project)
        assertEquals("first", choice.draft.text)
        machine.tap(choice)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.change(projectEntry("p", "🦈".repeat(101)))
        testScheduler.runCurrent()
        assertNotNull(machine.connection)
        val kept =
            machine.link.directory.snapshot.value.entities.getValue(EntityKey("project", "p"))
        assertEquals("Demo", (kept.data as EntityData.Project).name)
    }

    @Test
    fun aCancelledMachineCannotMoveTheDraftOrNavigateOnALateReply() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val gate = fake.hold("sessions.send")
        fake.failNext("sessions.send", "internal", "failed")
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.send").size)
        machine.cancel()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(machine.newSession.destination)
        assertEquals("first", machine.drafts[DraftKey("office", null)].text)
        assertEquals("", machine.drafts[DraftKey("office", "s-3")].text)
    }

    @Test
    fun simultaneousReadsShareOneCallAndAFailedListBlocksEvenACachedChoice() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val gate = fake.hold("agents.list")
        val readCount = fake.params("agents.list").size
        fake.failNext("agents.list", "internal", "list failed")
        machine.selected.value = "s"
        machine.newSession.open(null)
        testScheduler.runCurrent()
        fake.change(FakeMachine.session("new", agent = "other"))
        testScheduler.runCurrent()
        assertEquals(readCount + 1, fake.params("agents.list").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("fake", machine.choices().agent?.id)
        machine.tap()
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun recoveringTheFirstMessageDoesNotEvictAnotherDraft() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val others = List(MOST_DRAFTS - 1) { DraftKey("other", "s$it") }
        for (key in others) machine.drafts[key] = Draft("keep $key")
        machine.newSession.edit("transfer")
        fake.failNext("sessions.send", "internal", "failed")
        machine.tap()
        testScheduler.runCurrent()
        assertEquals("transfer", machine.drafts[DraftKey("office", "s-3")].text)
        assertEquals("", machine.choices().draft.text)
        for (key in others) assertEquals("keep $key", machine.drafts[key].text)
    }

    @Test fun aRefusedStartKeepsTheOldestDraft() = startAtCapacity(false)

    @Test fun aLostStartKeepsTheOldestDraft() = startAtCapacity(true)

    private fun startAtCapacity(loseReply: Boolean) = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val gate = fake.hold("sessions.start")
        if (!loseReply) fake.failNext("sessions.start", "agent_unavailable", "unavailable")
        repeat(MOST_DRAFTS - 1) { machine.drafts[DraftKey("other", "s$it")] = Draft("other") }
        machine.tap()
        if (loseReply) testScheduler.runCurrent()
        machine.drafts[DraftKey("other", "new")] = Draft("new")
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
        if (loseReply) fake.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(machine.newSession.pending)
        assertNotNull(machine.newSession.failure)
        assertEquals("first", machine.choices().draft.text)
        assertEquals("", machine.drafts[DraftKey("other", "s0")].text)
        assertEquals("new", machine.drafts[DraftKey("other", "new")].text)
        machine.drafts[DraftKey("other", "after")] = Draft("after")
        assertEquals("", machine.choices().draft.text)
    }

    @Test
    fun aFullStoreKeepsBothTheFirstMessageAndAnOccupiedDestination() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val machine = owner(fake)
        val gate = fake.hold("sessions.send")
        fake.failNext("sessions.send", "internal", "failed")
        machine.tap()
        testScheduler.runCurrent()
        machine.selected.value = "s-3"
        testScheduler.runCurrent()
        val composer = machine.composer!!
        composer.draft = Draft("existing")
        repeat(MOST_DRAFTS) { machine.drafts[DraftKey("other", "s$it")] = Draft("other") }
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("existing", composer.draft.text)
        assertEquals("", machine.drafts[DraftKey("other", "s1")].text)
        assertEquals("other", machine.drafts[DraftKey("other", "s2")].text)
        assertEquals("first", machine.choices().draft.text)
        assertTrue(composer.failure!!.contains("still in Start a session"))
    }

    @Test
    fun openingResolvesTheRememberedAgentAgainstTheFreshList() = runTest {
        val a = agentEntry("a", modes = listOf("ask", "full-access"))
        val b = agentEntry("b")
        val both = catalogue(a, b)
        val fake = FakeMachine(backgroundScope, agents = both)
        fake.connect()
        val replies = AgentReplies(fake, both)
        val machine = owner(replies)
        val form = machine.newSession
        for (choice in listOf("none", "agent", "mode")) {
            form.chooseModelOf("b", null)
            replies.list = catalogue(a, agentEntry("b", "signed-out"))
            machine.agents.refresh(machine.connection!!)
            testScheduler.runCurrent()
            assertEquals("a", machine.choices().agent?.id)
            replies.list = both
            val gate = fake.hold("agents.list")
            form.edit("")
            form.open(null)
            testScheduler.runCurrent()
            val cached = machine.choices().agent!!
            assertEquals("a", cached.id)
            when (choice) {
                "agent" -> form.chooseModelOf("a", null)
                "mode" -> form.chooseMode(cached, PermissionMode.ASK)
            }
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(if (choice == "none") "b" else "a", machine.choices().agent?.id)
            if (choice == "mode") assertEquals(PermissionMode.ASK, machine.choices().mode)
        }
    }

    @Test
    fun invisibleNamesFallBackToTheId() {
        val names =
            catalogue(agentEntry("a", name = " \u200b\u202e"), agentEntry("b", name = "A\u200bB"))
        assertEquals(
            listOf("a", "A\u200bB"),
            SessionMethods.agents.result(names).map { it.displayName },
        )
    }

    @Test
    fun aFullStoreWithEveryStartPendingReusesOnlyReleasedSlots() {
        val drafts = Drafts()
        val keys = List(MOST_DRAFTS) { DraftKey("machine$it", null) }
        val starts = keys.map {
            drafts[it] = Draft("first")
            drafts.Start(it)
        }
        val extra = DraftKey("machine0", "another")
        drafts[extra] = Draft("extra")
        assertEquals("", drafts[extra].text)
        for (key in keys) assertEquals("first", drafts[key].text)
        starts.last().close()
        drafts[extra] = Draft("extra")
        assertEquals("", drafts[keys.last()].text)
        assertEquals("extra", drafts[extra].text)
    }

    @Test
    fun firstSendRechecksCapabilitiesAfterCreation() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("images", "files")
        val machine = owner(fake)
        val input = machine.newSession.input
        input.add(picked("report"))
        testScheduler.runCurrent()
        val submitted = input.draft
        val gate = fake.hold("sessions.start")
        machine.tap()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
        fake.capabilities("images")
        machine.agents.refresh(machine.connection!!)
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.send").isEmpty())
        val id = checkNotNull(machine.newSession.destination)
        assertSame(submitted, machine.drafts[DraftKey(machine.machineId, id)])
        assertTrue(input.draft.empty)
    }

    @Test
    fun theServerPresetChoosesAgentAndModelUntilThePersonChooses() = runTest {
        val preset = buildJsonObject {
            put("agent", "two")
            put("model", "big")
            put("thinkingLevel", "high")
            put("fast", false)
        }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.settings("newSessionAgent" to preset)),
                agents = catalogue(agentEntry("one"), agentEntry("two")),
            )
        fake.connect()
        val machine = owner(fake)
        assertEquals("two", machine.choices().agent?.id)
        assertEquals(ModelChoice("big", "high"), machine.choices().choice)
        machine.newSession.chooseModelOf("one", null)
        machine.tap()
        machine.newSession.open(null)
        testScheduler.runCurrent()
        assertEquals("one", machine.choices().agent?.id)
    }

    @Test
    fun whatWasChosenLastStartsTheNextSessionUntilTheDefaultChanges() = runTest {
        val kept = KeptChoices()
        val agents =
            catalogue(
                capable("one", "models"),
                capable("two", "models").changed {
                    putJsonArray("permissionModes") {
                        for (mode in listOf("ask", "full-access")) addJsonObject {
                            put("mode", mode)
                            put("enforcedBy", "agent")
                        }
                    }
                },
            )
        fun preset(model: String) = buildJsonObject {
            put("agent", "one")
            put("model", model)
            put("thinkingLevel", JsonNull)
            put("fast", false)
        }
        fun settings(model: String) = FakeMachine.settings("newSessionAgent" to preset(model))
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), settings("a")),
                agents = agents,
            )
        fake.models["one"] = fullList
        fake.models["two"] = fullList
        fake.connect()
        fun launched() =
            MachineSessions(
                    fake,
                    "office",
                    backgroundScope,
                    MutableStateFlow(null),
                    StandardTestDispatcher(testScheduler),
                    keptChoices = kept,
                )
                .also {
                    it.newSession.open(null)
                    testScheduler.runCurrent()
                }
        val first = launched()
        assertEquals("one", first.choices().agent?.id)
        assertEquals(ModelChoice("a"), first.choices().choice)
        first.newSession.chooseModelOf("two", "b")
        testScheduler.runCurrent()
        first.newSession.chooseMode(first.choices().agent!!, PermissionMode.FULL_ACCESS)
        first.newSession.edit("go")
        first.tap()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.start").size)
        for (form in listOf(first.also { it.newSession.open(null) }, launched())) {
            testScheduler.runCurrent()
            assertEquals("two", form.choices().agent?.id)
            assertEquals(ModelChoice("b"), form.choices().choice)
            assertEquals(PermissionMode.FULL_ACCESS, form.choices().mode)
        }
        fake.change(settings("b"))
        testScheduler.runCurrent()
        assertEquals("one", first.choices().agent?.id)
        assertEquals(ModelChoice("b"), first.choices().choice)
        assertNull(kept.on("office").model)
        assertEquals(PermissionMode.FULL_ACCESS, kept.on("office").mode?.mode)
    }

    private fun ownStart(agent: String?, model: String?, mode: String?, id: String = "own") =
        projectEntry(id, "Own").sessionData {
            agent?.let {
                putJsonObject("startAgent") {
                    put("agent", it)
                    put("model", model)
                    put("thinkingLevel", JsonNull)
                    put("fast", false)
                }
            }
            mode?.let { put("startMode", it) }
        }

    private suspend fun TestScope.withOwnStart(
        own: JsonObject
    ): Pair<FakeMachine, MachineSessions> {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), own, FakeMachine.settings()),
                agents = catalogue(capable("one", "models"), capable("two", "models")),
            )
        fake.models["one"] = fullList
        fake.models["two"] = fullList
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                keptChoices = KeptChoices(),
            )
        return fake to machine
    }

    private fun TestScope.openIn(machine: MachineSessions, project: String) {
        machine.newSession.open(project)
        testScheduler.runCurrent()
    }

    private fun MachineSessions.starts() =
        choices().let { Triple(it.agent?.id, it.choice.model, it.mode) }

    @Test
    fun theStartOfAProjectWinsOverWhatWasChosenInAnother() = runTest {
        val (fake, machine) = withOwnStart(ownStart("two", "b", "full-access"))
        openIn(machine, "p")
        machine.newSession.chooseModelOf("one", "c")
        machine.newSession.chooseMode(machine.choices().agent!!, PermissionMode.ASK)
        testScheduler.runCurrent()
        openIn(machine, "own")
        assertEquals(Triple("two", "b", PermissionMode.FULL_ACCESS), machine.starts())
        machine.newSession.edit("go")
        machine.tap()
        testScheduler.runCurrent()
        val sent = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("two"), sent["agent"])
        assertEquals(JsonPrimitive("full-access"), sent["mode"])
        openIn(machine, "p")
        assertEquals(Triple("one", "c", PermissionMode.ASK), machine.starts())
    }

    @Test
    fun aChoiceOverTheStartOfAProjectCountsOnlyThereUntilThatStartChanges() = runTest {
        val (fake, machine) = withOwnStart(ownStart("two", "b", "full-access"))
        openIn(machine, "own")
        machine.newSession.chooseModelOf("one", "c")
        testScheduler.runCurrent()
        machine.newSession.chooseMode(machine.choices().agent!!, PermissionMode.ASK)
        assertEquals(Triple("one", "c", PermissionMode.ASK), machine.starts())
        openIn(machine, "p")
        assertNotEquals("c", machine.choices().choice.model)
        openIn(machine, "own")
        assertEquals(Triple("one", "c", PermissionMode.ASK), machine.starts())
        fake.change(ownStart("two", "a", "ask"))
        testScheduler.runCurrent()
        openIn(machine, "own")
        assertEquals(Triple("two", "a", PermissionMode.ASK), machine.starts())
    }

    @Test
    fun aComputerWithoutTheAgentOrModelOfAProjectStartsWithItsDefault() = runTest {
        for (own in listOf(ownStart("gone", "b", null), ownStart("two", "gone", null))) {
            val (_, machine) = withOwnStart(own)
            openIn(machine, "own")
            assertEquals("one", machine.choices().agent?.id)
            assertNotEquals("gone", machine.choices().choice.model)
            assertEquals(PermissionMode.ASK, machine.choices().mode)
        }
    }

    @Test
    fun permissionsOfAProjectThatThisAppDoesNotKnowAreAskedFor() = runTest {
        val (_, machine) = withOwnStart(ownStart(null, null, "later-mode"))
        openIn(machine, "own")
        assertNull(machine.choices().mode)
        assertNotNull(machine.choices().modeProblem)
        machine.newSession.chooseMode(machine.choices().agent!!, PermissionMode.ASK)
        assertEquals(PermissionMode.ASK, machine.choices().mode)
    }

    @Test
    fun closingTheNewSessionClosesItsAddSheet() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val form = owner(fake).newSession
        form.open(null)
        form.input.showAdd = true
        form.close()
        form.open(null)
        assertFalse(form.input.showAdd)
    }

    @Test
    fun aProjectJustMadeStaysTheChosenOneUntilAnotherIsChosen() = runTest {
        val entries = listOf(projectEntry("old", "Old"), FakeMachine.session("s", "old"))
        val fake = FakeMachine(backgroundScope, entries)
        fake.connect()
        val machine = owner(fake)
        val form = machine.newSession
        form.edit("")
        fun project() = machine.choices().project?.id
        assertEquals("old", project())
        form.startIn("new")
        assertEquals("old", project())
        fake.change(projectEntry("new", "New"))
        testScheduler.runCurrent()
        assertEquals("new", project())
        form.close()
        form.open(null)
        assertEquals("new", project())
        form.chooseProject("old")
        form.open(null)
        assertEquals("old", project())
        form.startIn("new")
        form.leaveMade()
        form.open(null)
        assertEquals("old", project())
    }

    @Test
    fun aNewSessionStartsWithTheModelSavedForItsAgentWhileItIsOffered() = runTest {
        val saved = buildJsonObject { putJsonObject("fake") { put("startWith", "b") } }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.settings("agentPreferences" to saved)),
                agents = catalogue(capable("fake", "models")),
            )
        fake.models["fake"] = fullList
        fake.connect()
        val machine = owner(fake)
        assertEquals(ModelChoice("b"), machine.choices().choice)
        machine.newSession.close()
        fake.models["fake"] = listing(model("a", default = true))
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        machine.newSession.open(null)
        testScheduler.runCurrent()
        assertEquals(ModelChoice(), machine.choices().choice)
        assertFalse(machine.newSession.unavailable)
    }

    @Test
    fun theFirstSessionInAProjectTakesTheModelThePersonUsedLast() = runTest {
        fun started(id: String, created: Int, vararg more: Pair<String, JsonElement>) =
            FakeMachine.session(id, "old").let { entry ->
                val data =
                    entry.getValue("data").jsonObject + ("created" to JsonPrimitive(created)) + more
                JsonObject(entry + ("data" to JsonObject(data)))
            }
        val two = "agent" to JsonPrimitive("two")
        val entries =
            listOf(
                projectEntry("old", "Old"),
                projectEntry("new", "New"),
                started("s1", 1, two, "model" to JsonPrimitive("b")),
                started("s2", 2, two, "startedBy" to JsonPrimitive("s1")),
            )
        val fake =
            FakeMachine(
                backgroundScope,
                entries,
                agents = catalogue(capable("one", "models"), capable("two", "models")),
            )
        fake.models["one"] = fullList
        fake.models["two"] = fullList
        fake.connect()
        val machine = owner(fake)
        machine.newSession.chooseProject("new")
        assertEquals("two", machine.choices().agent?.id)
        assertEquals(ModelChoice("b"), machine.choices().choice)
    }
}
