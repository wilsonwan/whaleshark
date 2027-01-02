package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.computers.JoinResult
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.PhoneKey
import io.github.wilsonwan.whaleshark.connection.SignInResult
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private const val LATHE = "11111111-1111-4111-8111-111111111111"
private const val KILN = "22222222-2222-4222-8222-222222222222"
private const val PRESS = "33333333-3333-4333-8333-333333333333"
private val request = "a".repeat(32)
private val kilnAddress = Address("kiln.example", 22)

class YourOtherComputersTest : ShellFixture() {
    private val signIns = AtomicInteger()
    private val otherKey = HostKey("ssh-ed25519", PhoneKey(ByteArray(32) { 9 }).blob)

    private fun listed(
        id: String,
        name: String,
        key: HostKey = app.offered,
        closed: String? = null,
    ) =
        ListedComputer(
            id,
            name,
            "laptop",
            "ada",
            if (closed == null) listOf(ListedAddress("${name.lowercase()}.example", 22))
            else emptyList(),
            listOf(ListedKey(key.type, Base64.getEncoder().encodeToString(key.blob))),
            closed,
        )

    private fun machine(id: String, name: String) = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            put("hostName", name.lowercase())
            put("icon", "")
            put("serverId", id)
        }
    }

    /** A phone that is connected to Lathe, and has [others] on its list. */
    private suspend fun TestScope.open(
        vararg others: ListedComputer,
        hub: HubDeviceServer? = null,
    ): FakeMachine {
        app.signIn = {
            signIns.incrementAndGet()
            SignInResult.Success
        }
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), machine(LATHE, "Lathe")))
        fake.features += Computers.FEATURE
        if (hub != null) {
            fake.features += listOf(Hub.FEATURE, Hub.DEVICES)
            hub.install(fake)
        }
        fake.answers("computers.subscribe") {
            buildJsonObject { put("computer", listed(LATHE, "Lathe").json()) }
        }
        fake.answers("access.subscribe") { buildJsonObject { putJsonArray("requests") {} } }
        fake.answers("access.ask") { buildJsonObject { put("request", request) } }
        for (method in listOf("access.open", "access.cancel", "access.offer", "access.answer")) {
            fake.answers(method) { JsonObject(emptyMap()) }
        }
        fake.connect()
        val kiln = FakeMachine(backgroundScope, listOf(machine(KILN, "Kiln")))
        kiln.connect()
        supply(kiln)
        val atKiln = app.sessions!!
        supply(fake)
        val atLathe = app.sessions!!
        app.sessions = { connection, project ->
            (if (connection.entry.id == "m") atLathe else atKiln)(connection, project)
        }
        openSavedMachine()
        flush()
        compose.runOnIdle { for (one in others) app.shared.computers.saw(one) }
        openSettings("connections")
        awaitSent(fake, "access.subscribe")
        if (hub != null) compose.runOnIdle { app.hub.choice.choose(LATHE) }
        return fake
    }

    /** The phone's key and what it knows are read off the main thread. */
    private fun TestScope.awaitNode(matcher: SemanticsMatcher) =
        compose.waitUntil(10000) {
            flush()
            compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }

    private fun TestScope.awaitSent(fake: FakeMachine, method: String) =
        compose.waitUntil(10000) {
            flush()
            fake.sent(method).isNotEmpty()
        }

    private fun FakeMachine.sent(method: String) =
        calls.filter { it.method == method }.map { it.params.jsonObject }

    /** Another device takes part, and [answer] is what its person is said to have pressed. */
    private suspend fun TestScope.shows(fake: FakeMachine): String {
        awaitSent(fake, "access.ask")
        flush()
        val value = Access.random()
        fake.emit(
            Event(
                Access.OFFERED,
                buildJsonObject {
                    put("request", request)
                    put("value", value)
                },
            )
        )
        awaitNode(hasTestTag("let-in-number"))
        return compose
            .onNodeWithTag("let-in-number", useUnmergedTree = true)
            .fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.Text]
            .single()
            .text
    }

    private suspend fun TestScope.letsIn(fake: FakeMachine, vararg ids: String) {
        fake.emit(
            Event(
                Access.ENDED,
                buildJsonObject {
                    put("request", request)
                    put("letIn", true)
                    putJsonArray("done") { ids.forEach(::add) }
                    putJsonArray("problems") {}
                },
            )
        )
        flush()
    }

    private fun saved() = shell.machines.value!!.map { it.name }

    private fun awaitSaved(name: String) =
        compose.waitUntil(10000) {
            compose.waitForIdle()
            name in saved()
        }

    private fun pinOf(name: String): HostKey? {
        val entry = shell.machines.value!!.single { it.name == name }.entry
        return app.engine.knownHosts.find(entry.id, entry.addresses.first())
    }

    private suspend fun approvedHub(vararg descriptions: ListedComputer) =
        HubDeviceServer(LATHE, KILN, shell.testDeviceKey()).also {
            it.approved = true
            it.descriptions = descriptions.toList()
        }

    @Test
    fun approvalFindsAndPinsTheComputerWithoutAnAccessRequest() = runTest {
        val kiln = listed(KILN, "Kiln")
        val server = approvedHub(kiln, listed(PRESS, "Press").copy(hostKeys = emptyList()))
        server.approved = false
        val fake = open(hub = server)
        compose.waitUntil(10000) {
            flush()
            app.hub.devices?.status != null
        }
        assertTrue(fake.sent("hub.deviceComputers").isEmpty())
        server.approved = true
        awaitSent(fake, "hub.deviceComputers")
        compose.waitUntil(10000) {
            flush()
            "Kiln" in saved() && signIns.get() > 0
        }
        assertEquals(listOf("Kiln", "Lathe"), saved())
        assertEquals(app.offered, pinOf("Kiln"))
        assertTrue(fake.sent("access.ask").isEmpty())
        tag("trust").assertDoesNotExist()
    }

    @Test
    fun aHubCannotReplaceTheRememberedKeyOrStartASignIn() = runTest {
        app.engine.knownHosts.remember(KILN, mapOf(kilnAddress to otherKey))
        val fake = open(hub = approvedHub(listed(KILN, "Kiln")))
        awaitSent(fake, "hub.deviceComputers")
        awaitNode(hasTestTag("hub-key-changed"))
        assertEquals(setOf(otherKey), app.engine.knownHosts.remembered(KILN))
        assertEquals(listOf("Lathe"), saved())
        assertEquals(0, signIns.get())
        tap("hub-key-changed")
        tag("host0").assert(hasText("kiln.example"))
        awaitNode(hasText(otherKey.fingerprint, substring = true))
        compose.onNodeWithText(app.offered.fingerprint, substring = true).assertExists()
        assertEquals(0, signIns.get())
    }

    private suspend fun TestScope.fullComputer(host: String): String {
        open()
        val pins = (1..4).associate { Address("$host$it", 22) to app.offered }
        app.scope.launch { shell.takeIn(listed(KILN, "Kiln"), pins) }
        awaitSaved("Kiln")
        return checkNotNull(shell.connectionTo(KILN))
    }

    private val tailnet = Address("100.80.1.2", 22)

    private suspend fun TestScope.discoverTailnet(): JoinResult {
        val kiln = listed(KILN, "Kiln").copy(addresses = listOf(ListedAddress(tailnet.host, 22)))
        val joined = app.scope.async { shell.fromHub(kiln) }
        compose.waitUntil(10000) {
            flush()
            joined.isCompleted
        }
        return joined.await()
    }

    @Test
    fun hubRetriesWritingAnExtraRoute() = runTest {
        val id = fullComputer("saved")
        val file = app.noBackupFilesDir.resolve("learned-ways.json")
        file.delete()
        assertTrue(file.mkdir())
        val failed = discoverTailnet()
        assertTrue(file.delete())
        assertEquals(JoinResult.Joined(id), discoverTailnet())
        assertEquals(listOf(tailnet), app.engine.learnedWays.of(id).addresses)
        assertEquals(JoinResult.NotSaved(SAVE_FAILED), failed)
    }

    @Test
    @Config(sdk = [37])
    fun hubReachesTailnetWhenAllSavedAddressesNeedPermission() = runTest {
        val id = fullComputer("192.168.1.")
        assertEquals(null, app.engine.connections.get(id))
        assertEquals(JoinResult.Joined(id), discoverTailnet())
        val connection = checkNotNull(app.engine.connections.get(id))
        compose.waitUntil(10000) {
            flush()
            connection.ways.value.any { it.address == tailnet }
        }
        assertEquals(setOf(tailnet), connection.entry.onlyLearned)
        val reload = app.scope.async { shell.load() }
        compose.waitUntil(10000) {
            flush()
            reload.isCompleted
        }
        reload.await()
        assertEquals(setOf(tailnet), app.engine.connections.get(id)?.entry?.onlyLearned)
        assertEquals(4, shell.machines.value!!.single { it.entry.id == id }.entry.addresses.size)
    }

    @Test
    fun hubAddressesKeepTheSavedPortAndLearnTheOverflow() = runTest {
        open()
        val kiln = listed(KILN, "Kiln")
        val saved = Address("forward.example", 2222)
        app.scope.launch { shell.takeIn(kiln, mapOf(saved to app.offered)) }
        awaitSaved("Kiln")
        val id = checkNotNull(shell.connectionTo(KILN))
        val routes = (1..8).map { Address("10.32.43.$it", 22) }
        val description = kiln.copy(addresses = routes.map { ListedAddress(it.host, it.port) })
        val joined = app.scope.async { shell.fromHub(description) }
        compose.waitUntil(10000) {
            flush()
            joined.isCompleted
        }
        assertEquals(JoinResult.Joined(id), joined.await())
        val entry = shell.machines.value!!.single { it.entry.id == id }.entry
        assertEquals(listOf(saved) + routes.take(3), entry.addresses)
        compose.waitUntil(10000) {
            flush()
            app.engine.learnedWays.of(id).addresses == routes.drop(3)
        }
        assertEquals(app.offered, app.engine.knownHosts.find(id, saved))
    }

    @Test
    fun removalSurvivesReloadAndAnotherHubReport() = runTest {
        val kiln = listed(KILN, "Kiln")
        val fake = open(hub = approvedHub(kiln))
        awaitSent(fake, "hub.deviceComputers")
        awaitSaved("Kiln")
        val entry = shell.machines.value!!.single { it.name == "Kiln" }.entry
        val discovery =
            app.scope.async {
                shell.edit(entry, null, emptyMap())
                shell.load()
                shell.fromHub(kiln)
            }
        compose.waitUntil(10000) {
            flush()
            discovery.isCompleted
        }
        discovery.await()
        assertEquals(listOf("Lathe"), saved())
        val manual = app.scope.async { shell.takeIn(kiln, mapOf(kilnAddress to app.offered)) }
        awaitSaved("Kiln")
        val again = app.scope.async { shell.fromHub(kiln) }
        compose.waitUntil(10000) {
            flush()
            again.isCompleted
        }
        assertEquals(manual.await(), again.await())
    }

    private suspend fun TestScope.removeKiln() {
        val entry = shell.machines.value!!.single { it.name == "Kiln" }.entry
        val removal = app.scope.async { shell.edit(entry, null, emptyMap()) }
        compose.waitUntil(10000) {
            flush()
            removal.isCompleted
        }
        removal.await()
    }

    @Test
    fun removingAnUnconfirmedPasswordConnectionKeepsTheComputerRemoved() = runTest {
        val kiln = listed(KILN, "Kiln")
        open(kiln)
        app.scope.launch { shell.fromHub(kiln) }
        awaitSaved("Kiln")
        removeKiln()
        app.sessions = null
        app.offlineAddress = kilnAddress
        compose.runOnIdle { shell.add(kiln.form(kiln.reachedAt()), emptyMap(), listed = kiln) }
        awaitSaved("Kiln")
        assertEquals(null, shell.connectionTo(KILN))
        removeKiln()
        assertEquals(JoinResult.NoAccess, discoverTailnet())
        assertEquals(listOf("Lathe"), saved())
    }

    @Test
    fun aRemovedComputerUsesTheNewHubAddressOnlyWhenAsked() = runTest {
        val kiln = listed(KILN, "Kiln")
        val server = approvedHub(kiln)
        val fake = open(kiln, hub = server)
        awaitSent(fake, "hub.deviceComputers")
        awaitSaved("Kiln")
        removeKiln()
        app.offlineAddress = kilnAddress
        server.descriptions = listOf(kiln.copy(addresses = listOf(ListedAddress(tailnet.host, 22))))
        val polls = fake.sent("hub.deviceComputers").size
        compose.waitUntil(15000) {
            flush()
            fake.sent("hub.deviceComputers").size >= polls + 2
        }
        assertEquals(listOf("Lathe"), saved())
        assertEquals(
            listOf(kilnAddress),
            app.shared.computers.entries.value.single { it.id == KILN }.reachedAt(),
        )
        assertEquals(listOf(tailnet), app.others.entries.value.single { it.id == KILN }.reachedAt())
        tag("connect-$KILN").performScrollTo().performClick()
        awaitSaved("Kiln")
        assertEquals(
            listOf(tailnet),
            shell.machines.value!!.single { it.name == "Kiln" }.entry.addresses,
        )
    }

    @Test
    fun aNewAddressForTheSameComputerGetsTheKnownKey() = runTest {
        val kiln = listed(KILN, "Kiln")
        val server = approvedHub(kiln)
        val fake = open(hub = server)
        awaitSent(fake, "hub.deviceComputers")
        awaitSaved("Kiln")
        val id = shell.connectionTo(KILN)
        val moved = Address("new.example", 22)
        server.descriptions = listOf(kiln.copy(addresses = listOf(ListedAddress(moved.host, 22))))
        compose.waitUntil(10000) {
            flush()
            shell.machines.value.orEmpty().any { it.entry.id == id && moved in it.entry.addresses }
        }
        assertEquals(app.offered, app.engine.knownHosts.find(checkNotNull(id), moved))
        assertEquals(listOf("Kiln", "Lathe"), saved())
    }

    @Test
    fun discoveryRetriesAnUnchangedComputerAfterASaveFailure() = runTest {
        val server = approvedHub(listed(KILN, "Kiln"))
        server.approved = false
        val fake = open(hub = server)
        val file = app.noBackupFilesDir.resolve("machines.json")
        val original = file.readBytes()
        assertTrue(file.delete())
        assertTrue(file.mkdir())
        server.approved = true
        compose.waitUntil(10000) {
            flush()
            app.hub.devices?.problem == SAVE_FAILED
        }
        assertFalse("Kiln" in saved())
        assertTrue(file.delete())
        file.writeBytes(original)
        val polls = fake.sent("hub.deviceComputers").size
        compose.waitUntil(15000) {
            flush()
            fake.sent("hub.deviceComputers").size >= polls + 2
        }
        assertTrue("Kiln" in saved())
        assertEquals(null, app.hub.devices?.problem)
    }

    @Test
    fun aFullComputerMakingRoomRetriesAtTheSameSequence() = runTest {
        val server = approvedHub(listed(KILN, "Kiln"))
        server.problem = "Full"
        server.applied = 1
        val fake = open(hub = server)
        app.signIn = {
            signIns.incrementAndGet()
            if (server.problem == null) SignInResult.Success else SignInResult.Rejected
        }
        awaitSent(fake, "hub.deviceComputers")
        compose.waitUntil(10000) {
            flush()
            signIns.get() > 0 && fake.sent("hub.deviceComputers").size >= 2
        }
        val before = signIns.get()
        server.problem = null
        compose.waitUntil(10000) {
            flush()
            signIns.get() > before
        }
        assertTrue(fake.sent("access.ask").isEmpty())
    }

    @Test
    fun theSavedKeyWinsEvenWhenTheHubListsAnotherOneFirst() = runTest {
        val kiln = listed(KILN, "Kiln")
        app.engine.knownHosts.remember(KILN, mapOf(kilnAddress to app.offered))
        val keys = listed(KILN, "Kiln", otherKey).hostKeys + kiln.hostKeys
        val fake = open(hub = approvedHub(kiln.copy(hostKeys = keys)))
        awaitSent(fake, "hub.deviceComputers")
        awaitSaved("Kiln")
        assertEquals(app.offered, pinOf("Kiln"))
        tag("hub-key-changed").assertDoesNotExist()
    }

    @Test
    fun aDifferentKeyAtTheAddressStopsBeforeAuthentication() = runTest {
        val fake = open(hub = approvedHub(listed(KILN, "Kiln", otherKey)))
        awaitSent(fake, "hub.deviceComputers")
        awaitSaved("Kiln")
        compose.waitUntil(10000) {
            val state = shell.machines.value!!.find { it.name == "Kiln" }?.connection?.state?.value
            state is MachineState.NeedsPerson
        }
        assertEquals(otherKey, pinOf("Kiln"))
        assertEquals(0, signIns.get())
    }

    @Test
    fun aWaitingRequestCanBeApprovedAtTheHubAfterCheckingItsNumber() = runTest {
        val server = HubDeviceServer(LATHE, KILN, Access.random())
        val fake = open(hub = server)
        val number = asks(fake)
        awaitNode(hasTestTag("access-hub"))
        compose.mainClock.advanceTimeBy(2 * ANSWER_DELAY)
        tag("access-hub").performScrollTo().performClick()
        compose
            .onNodeWithText("Let Workbench in on Lathe and barge?", substring = true)
            .assertExists()
        compose.onNodeWithText(number, substring = true).assertExists()
        assertTrue(fake.sent("hub.approveDevice").isEmpty())
        tap("confirm")
        awaitSent(fake, "access.answer")
        assertEquals(JsonPrimitive("Workbench"), fake.sent("hub.approveDevice").single()["name"])
        assertTrue(fake.sent("phones.letIn").isEmpty())
        assertTrue(fake.sent("hub.deviceComputers").isEmpty())
    }

    @Test
    fun theOthersAreListedWithWhatCanBeDone() = runTest {
        open(
            listed(KILN, "Kiln"),
            listed(PRESS, "Press", closed = "It has no SSH server running."),
        )
        compose.onNodeWithText("Your other computers").performScrollTo().assertIsDisplayed()
        tag("connect-$KILN").assertExists()
        tag("connect-$PRESS").assertDoesNotExist()
        tag("connect-all").assertDoesNotExist()
        compose.onNodeWithText("It has no SSH server running.").assertExists()
        assertControls()
        tag("more-$KILN").performScrollTo().performClick()
        tap("hide-computer")
        tag("listed-$KILN").assertDoesNotExist()
        tag("more-$PRESS").performScrollTo().performClick()
        tap("forget-computer")
        tap("confirm")
        tag("other-computers").assertDoesNotExist()
        assertEquals(0, signIns.get())
    }

    @Test
    fun nothingIsTrustedOrTriedBeforeThePersonComparedTheNumber() = runTest {
        val fake = open(listed(KILN, "Kiln"))
        tag("connect-$KILN").performScrollTo().performClick()
        awaitNode(hasText("Open Whaleshark on a device that is connected to Kiln"))
        val number = shows(fake)
        letsIn(fake, KILN)
        compose.onNodeWithText("Does the other device show $number too?").assertExists()
        assertEquals(0, signIns.get())
        compose.mainClock.advanceTimeBy(2 * ANSWER_DELAY)
        tag("other-number").performScrollTo().performClick()
        flush()
        compose
            .onNodeWithText("remove this phone from Kiln, under Phones", substring = true)
            .assertExists()
        assertEquals(0, signIns.get())
        assertEquals(emptySet<HostKey>(), app.engine.knownHosts.remembered(KILN))
        assertEquals(listOf("Lathe"), saved())
        tag("connect-stop").performScrollTo().performClick()
        tag("listed-$KILN").assertExists()
    }

    @Test
    fun theSameNumberConnectsAndPins() = runTest {
        val fake = open(listed(KILN, "Kiln"))
        tag("connect-$KILN").performScrollTo().performClick()
        flush()
        shows(fake)
        compose.mainClock.autoAdvance = false
        letsIn(fake, KILN)
        compose.mainClock.advanceTimeBy(ANSWER_DELAY / 2)
        tag("same-number").performScrollTo().performClick()
        compose.mainClock.autoAdvance = true
        flush()
        assertEquals("a touch that came too early", 0, signIns.get())
        compose.mainClock.advanceTimeBy(2 * ANSWER_DELAY)
        tag("same-number").performClick()
        awaitSaved("Kiln")
        assertEquals(app.offered, pinOf("Kiln"))
        val entry = shell.machines.value!!.single { it.name == "Kiln" }.entry
        assertTrue(app.added.holds(entry.id))
        assertTrue(signIns.get() >= 1)
        awaitTag("connections")
        tag("connect-listed").assertDoesNotExist()
        tag("listed-$KILN").assertDoesNotExist()
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun anotherComputerOfTheSameNameIsStillMissing() = runTest {
        val fake = open(listed(KILN, "Kiln"), listed(PRESS, "Kiln"))
        tag("connect-all").performScrollTo().performClick()
        shows(fake)
        letsIn(fake, KILN)
        compose.mainClock.advanceTimeBy(2 * ANSWER_DELAY)
        val gate = CompletableDeferred<Unit>()
        app.signIn = {
            gate.await()
            SignInResult.Success
        }
        val yes = tag("same-number").performScrollTo().fetchSemanticsNode().boundsInRoot
        connectionPicture("yes")
        tag("same-number").performClick()
        awaitNode(hasTestTag("connect-stop"))
        val cancel = tag("connect-stop").fetchSemanticsNode().boundsInRoot
        assertTrue(cancel.bottom <= yes.top)
        connectionPicture("connecting")
        gate.complete(Unit)
        awaitNode(hasTestTag("connect-again"))
        compose.onNodeWithText("Kiln is connected.").assertExists()
        compose
            .onNodeWithText("The device that answered is not connected to Kiln.", substring = true)
            .assertExists()
        tag("connect-again").performScrollTo().performClick()
        compose.waitUntil(10000) {
            flush()
            fake.sent("access.ask").size == 2
        }
        val asked = fake.sent("access.ask").last().getValue("computers").jsonArray
        assertEquals(listOf(JsonPrimitive(PRESS)), asked.toList())
    }

    @Test
    fun aComputerThatWasNotAskedForIsLeftAlone() = runTest {
        val fake = open(listed(KILN, "Kiln"), listed(PRESS, "Press"))
        tag("connect-$KILN").performScrollTo().performClick()
        flush()
        shows(fake)
        letsIn(fake, PRESS)
        tag("same-number").assertDoesNotExist()
        compose
            .onNodeWithText("The device that answered is not connected to Kiln.", substring = true)
            .assertExists()
        assertEquals(0, signIns.get())
        assertEquals(listOf("Lathe"), saved())
    }

    @Test
    fun aRemovedComputerIsBackOnTheListAndConnectsWithoutAQuestion() = runTest {
        val kiln = listed(KILN, "Kiln")
        val fake = open(kiln)
        app.scope.launch { shell.takeIn(kiln, mapOf(kilnAddress to app.offered)) }
        awaitSaved("Kiln")
        compose.waitUntil(10000) {
            flush()
            compose.onAllNodesWithTag("listed-$KILN").fetchSemanticsNodes().isEmpty()
        }
        val entry = shell.machines.value!!.single { it.name == "Kiln" }.entry
        app.scope.launch { shell.edit(entry, null, emptyMap()) }
        compose.waitUntil(10000) {
            flush()
            compose.onAllNodesWithTag("connect-$KILN").fetchSemanticsNodes().isNotEmpty()
        }
        tag("connect-$KILN").performScrollTo().performClick()
        awaitSaved("Kiln")
        flush()
        assertEquals(app.offered, pinOf("Kiln"))
        assertEquals(emptyList<Any>(), fake.sent("access.ask"))
        awaitTag("connections")
        tag("connections").assertIsDisplayed()
    }

    @Test
    fun aComputerThatIsConnectedToAgainIsToGetAServerAgain() = runTest {
        val kiln = listed(KILN, "Kiln")
        open(kiln)
        val pins = mapOf(kilnAddress to app.offered)
        app.scope.launch { shell.takeIn(kiln, pins) }
        awaitSaved("Kiln")
        val id = shell.machines.value!!.single { it.name == "Kiln" }.entry.id
        app.added.remove(id)
        assertFalse(app.added.holds(id))
        val extra = Address("kiln.local", 22)
        app.scope.launch { shell.takeIn(kiln, pins + (extra to app.offered)) }
        compose.waitUntil(10000) {
            flush()
            app.added.holds(id)
        }
        val entry = shell.machines.value!!.single { it.entry.id == id }.entry
        assertEquals(listOf(kilnAddress, extra), entry.addresses)
        assertEquals(app.offered, shell.pins(entry)[extra])
        assertEquals(listOf("Kiln", "Lathe"), saved())
    }

    @Test
    fun aRemovedComputerConnectsAsSoonAsItLeftTheList() = runTest {
        val kiln = listed(KILN, "Kiln")
        open(kiln)
        app.scope.launch { shell.takeIn(kiln, mapOf(kilnAddress to app.offered)) }
        awaitSaved("Kiln")
        val entry = shell.machines.value!!.single { it.name == "Kiln" }.entry
        val joined =
            app.scope.async {
                shell.machines.first { "Kiln" !in saved() }
                PhoneEntrance(shell).join(kiln, letIn = false)
            }
        app.scope.launch { shell.edit(entry, null, emptyMap()) }
        compose.waitUntil(10000) {
            flush()
            joined.isCompleted
        }
        assertEquals(JoinResult.Joined::class, joined.await()::class)
        assertEquals(listOf("Kiln", "Lathe"), saved())
    }

    @Test
    fun aChangedKeyOnTheListIsNotTheOneThePhoneKnows() = runTest {
        val fake = open(listed(KILN, "Kiln", otherKey))
        app.engine.knownHosts.remember(KILN, mapOf(kilnAddress to app.offered))
        tag("connect-$KILN").performScrollTo().performClick()
        awaitSent(fake, "access.ask")
        assertEquals(0, signIns.get())
        assertEquals(setOf(app.offered), app.engine.knownHosts.remembered(KILN))
    }

    private fun TestScope.byHand(fake: FakeMachine) {
        tag("connect-$KILN").performScrollTo().performClick()
        awaitSent(fake, "access.ask")
        tag("connect-by-hand").performScrollTo().performClick()
        tag("user").assert(hasText("ada"))
        tag("host0").assert(hasText("kiln.example"))
        tag("save").performScrollTo().performClick()
    }

    @Test
    fun byHandTheKeyIsComparedAsForAnyComputer() = runTest {
        val fake = open(listed(KILN, "Kiln"))
        byHand(fake)
        awaitTag("trust")
        assertEquals(1, fake.sent("access.cancel").size)
        assertEquals(null, pinOf("Kiln"))
        tap("trust")
        compose.waitUntil(10000) { pinOf("Kiln") == app.offered }
    }

    @Test
    fun byHandAnotherKeyThanTheListedOneEndsThere() = runTest {
        val fake = open(listed(KILN, "Kiln", otherKey))
        byHand(fake)
        awaitTag("not-listed")
        compose.onNodeWithText("This is not the Kiln on your list").assertExists()
        tag("trust").assertDoesNotExist()
        tap("not-listed")
        assertEquals(0, signIns.get())
        assertEquals(null, pinOf("Kiln"))
    }

    private suspend fun TestScope.asks(fake: FakeMachine): String {
        val opening =
            AccessOpening(
                Access.random(),
                Access.random(),
                "Workbench",
                listOf(AccessOpening.Asked(LATHE, listed(LATHE, "Lathe").hostKeys)),
            )
        var value = ""
        fake.answers("access.agree") { params ->
            value = params.getValue("value").jsonPrimitive.content
            buildJsonObject { put("value", value) }
        }
        fake.answers("phones.letIn") { buildJsonObject { put("state", "let-in") } }
        fun waiting(opened: Boolean) =
            Event(
                Access.CHANGED,
                buildJsonObject {
                    putJsonArray("requests") {
                        addJsonObject {
                            put("request", request)
                            put("commitment", opening.commitment())
                            putJsonArray("computers") { add(LATHE) }
                            if (opened)
                                put(
                                    "opened",
                                    buildJsonObject {
                                        put("value", value)
                                        put(
                                            "opening",
                                            Access.open(request, value, opening)
                                                .params["opening"]!!,
                                        )
                                    },
                                )
                        }
                    }
                },
            )
        fake.emit(waiting(opened = false))
        awaitSent(fake, "access.offer")
        fake.emit(waiting(opened = true))
        awaitNode(hasTestTag("access-card"))
        return grouped(opening.number(value))
    }

    @Test
    fun aDeviceThatAsksIsLetInOnlyByThePerson() = runTest {
        val fake = open()
        val number = asks(fake)
        tag("access-hub").assertDoesNotExist()
        compose.onNodeWithText("Workbench wants to use Lathe").assertExists()
        compose.onNodeWithText(number).assertExists()
        assertEquals(emptyList<Any>(), fake.sent("phones.letIn"))
        systemBack()
        compose.mainClock.advanceTimeBy(2 * ANSWER_DELAY)
        tag("access-let-in").performClick()
        flush()
        assertEquals(
            "Workbench",
            fake.sent("phones.letIn").single().getValue("name").jsonPrimitive.content,
        )
        assertEquals(
            JsonPrimitive(app.shared.app),
            fake.sent("phones.letIn").single().getValue("by"),
        )
        assertEquals(JsonPrimitive(true), fake.sent("access.answer").single().getValue("letIn"))
        tag("access-card").assertDoesNotExist()
    }

    @Test
    fun aRefusedDeviceGetsNothing() = runTest {
        val fake = open()
        asks(fake)
        compose.mainClock.advanceTimeBy(2 * ANSWER_DELAY)
        tag("access-refuse").performClick()
        flush()
        assertEquals(emptyList<Any>(), fake.sent("phones.letIn"))
        assertEquals(JsonPrimitive(false), fake.sent("access.answer").single().getValue("letIn"))
        tag("access-card").assertDoesNotExist()
    }
}
