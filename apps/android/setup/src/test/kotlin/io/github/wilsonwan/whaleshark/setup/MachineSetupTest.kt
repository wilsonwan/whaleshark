package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

internal const val MISSING = "WHALESHARK-ATTACH 1 not-installed"

internal fun facts(version: String = "1.0.0") = FACTS.replace("1.2.3", version)

internal fun directory(
    seq: Long,
    state: String = "idle",
    previous: Long? = null,
    entitySeq: Long = seq,
    id: String = "s",
) =
    Json.parseToJsonElement(
            """{"epoch":"e","seq":$seq,${if (previous == null) """"reset":true""" else """"previous":$previous"""},
            "entities":[{"kind":"session","id":"$id","seq":$entitySeq,"data":{"project":"p","agent":"a",
            "title":"s","state":"$state","created":1,"lastActivity":1}}]}"""
        )
        .jsonObject

internal fun protocol(
    version: String = "1.0.0",
    major: Long = 1,
    features: List<String> = emptyList(),
) =
    ScriptedServer().apply {
        greeting = Hello(major, features, AppInfo("server", version))
        answer = {
            if (it.method == "server.activity")
                Reply.Failure(it.id, ReplyError("unknown_method", "Unknown method."))
            else Reply.Success(it.id, directory(1))
        }
    }

internal class Scripts {
    val calls = CopyOnWriteArrayList<String>()
    @Volatile var probe = facts()
    @Volatile var preview = PREVIEW
    @Volatile var rolled = ROLLED
    @Volatile var failure: Pair<String, Int>? = null
    @Volatile var before: (String, RemoteCommand) -> Unit = { _, _ -> }
    @Volatile var cpu = Cpu.X64
    /** The state of an update right after the computer took it. */
    @Volatile var taken = "wait"
    private var run = ""

    fun told(update: String? = null, result: String? = null) {
        probe =
            probe
                .replace(Regex("\\nupdate=.*"), "\nupdate=${update ?: "none"}")
                .replace(Regex("\\nresult=.*"), "\nresult=${result ?: "none"}")
    }

    fun state(name: String) {
        probe = probe.replace(Regex("(\\nupdate=\\S+ \\S+) \\S+"), "$1 $name")
    }

    /** The id and what was chosen, when [bytes] are the script that leaves an update there. */
    private fun handOver(bytes: ByteArray): Pair<String, String>? {
        val (run, by, now, replaces) =
            listOf("run", "by", "now", "replaces").map { name ->
                Regex("\n$name='([a-z0-9]+)'\n").find(bytes.decodeToString())?.groupValues?.get(1)
                    ?: return null
            }
        val expected =
            fixtureRelease[cpu]
                .handOver
                .input(run, by == "person", now == "yes", replaces.takeIf { it != "none" })
        return if (bytes.contentEquals(expected)) run to "handOver $by $now $replaces" else null
    }

    fun respond(remote: RemoteCommand): Int {
        val bytes = remote.stdin.readNBytes(16385)
        if (bytes.isEmpty()) return 1
        val file = fixtureRelease[cpu]
        val id =
            Regex("""\nrun='([a-f0-9]{12})'\n""").find(bytes.decodeToString())?.groupValues?.get(1)
        val handed = handOver(bytes)
        val there = Regex("\nupdate=([a-f0-9]{12})").find(probe)?.groupValues?.get(1)
        val command =
            when {
                handed != null -> handed.second
                there != null && bytes.contentEquals(cancelUpdateInput.input(there)) -> "cancel"
                there != null && bytes.contentEquals(hurryUpdateInput.input(there)) -> "hurry"
                bytes.contentEquals(probeInput.encodeToByteArray()) -> "probe"
                bytes.contentEquals(previewInput.encodeToByteArray()) -> "preview"
                bytes.contentEquals(rollbackInput.encodeToByteArray()) -> "rollback"
                bytes.contentEquals(lingerInput.encodeToByteArray()) -> "linger"
                id != null && bytes.contentEquals(file.stage.input(id)) -> "stage".also { run = id }
                id == run && bytes.contentEquals(file.install.input(run)) -> "install"
                id == run && bytes.contentEquals(file.installIfStopped.input(run)) -> "stopped"
                else -> error("Unexpected script")
            }
        calls.add(command)
        before(command, remote)
        val code = failure?.takeIf { it.first == command.substringBefore(' ') }?.second ?: 0
        if (code == 0 && handed != null)
            told("${handed.first} ${command.split(' ')[1]} $taken ${fixtureRelease.version}")
        if (code == 0 && command == "cancel") told(result = "cancelled ${fixtureRelease.version} ")
        if (code == 0 && command == "hurry") state("install")
        val output =
            when (command) {
                "probe" -> probe
                "stage" -> "STEP download\nSTEP verify\nSTEP unpack\nSTAGED /ignored\n"
                "preview" -> preview
                "rollback" -> rolled
                "install",
                "stopped" -> "STEP install\n".also { if (code == 0) probe = FACTS }
                else -> ""
            }
        remote.write(MARKER + output)
        return code
    }
}

internal suspend fun MachineSetup.finished(action: Action) =
    checkNotNull(progress.first { it.action == action && it.result != null }.result)

internal fun MachineSetup.ready() = setupState.value as SetupState.Ready

internal fun Outcome.refusal() = this as Outcome.Failure

class MachineSetupTest : SetupFixture() {
    private val scripts = Scripts()
    private val peer = protocol()
    private lateinit var setup: MachineSetup

    @Before
    fun engine() {
        server.setup = scripts::respond
        server.behaviour = peer.behind()
        setup = MachineSetup(machine, phone.scope, fixtureRelease)
    }

    private suspend fun live() {
        machine.start()
        machine.state.first { it is MachineState.Connected }
        assertTrue(setup.probe() is Outcome.Checked)
    }

    @Test
    fun offersFollowTheDesktopOrderAndOnlyCompareValidVersions() {
        fun status(
            text: String,
            state: MachineState? = null,
            version: ServerVersion? = ServerVersion.parse("1.2.3+test"),
        ) = checkNotNull(parseProbe(text, "box", fixtureRelease)).status(state, version)
        val missing = facts("none").replace("fetch=curl", "fetch=none")
        val newer = MachineState.Incompatible(AppInfo("server", "0.1.0"), 2)
        val old = MachineState.NotInstalled(NotInstalledReason.Old, 1)
        assertEquals(Status.UNSUPPORTED, status(missing.replace("Linux", "other"), newer))
        assertEquals(Status.NEWER, status(missing, newer))
        assertEquals(Status.MISSING_TOOLS, status(missing, old))
        assertEquals(Status.NOT_INSTALLED, status(facts("none")))
        assertEquals(Status.OLDER, status(facts("none"), old))
        assertEquals(Status.OLDER, status(facts("1.2.3-rc.2")))
        assertEquals(Status.CURRENT, status(facts("1.2.3+other")))
        assertEquals(Status.NEWER, status(facts("1.2.4")))
        assertNull(status(FACTS, version = null))
        val stopped = MachineState.NotRunning(1)
        val damaged = FACTS + "incomplete=yes\n"
        assertEquals(Status.REPAIR, status(FACTS, stopped))
        assertEquals(Status.REPAIR, status(FACTS.replace("service=yes", "service=no"), stopped))
        assertEquals(Status.OLDER, status(damaged, old))
        assertEquals(Status.NEWER, status(damaged, newer))
        assertEquals(Status.NEWER, status(facts("3.0.0"), stopped))
        assertEquals(Status.MISSING_TOOLS, status(damaged.replace("curl", "none"), stopped))
        assertNull(status(damaged, stopped, null))
        assertEquals(
            Status.CURRENT,
            status(damaged, MachineState.NeedsPerson(NeedsPersonReason.AuthRejected)),
        )
        fun connected(v: String) =
            MachineState.Connected(AppInfo("server", v), emptyList(), emptyList())
        val max = "9.0.0+" + "a".repeat(58)
        assertEquals(Status.NEWER, status(FACTS, connected(max)))
        assertEquals(Status.CURRENT, status(FACTS, connected(max + "a")))
        assertEquals(Status.CURRENT, status(FACTS, connected("invalid")))
        for (state in
            listOf(
                MachineState.Idle,
                MachineState.NotRunning(1),
                MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded),
                MachineState.Failed("x", 1),
            )) {
            assertFalse(state.tooOld())
        }
    }

    @Test
    fun aMissingLinkUsesTheStoppedGuardAndASeparateProbe() = loopback {
        scripts.probe = facts("none")
        scripts.cpu = Cpu.ARM64
        scripts.probe = scripts.probe.replace("x86_64", "arm64")
        server.behaviour = scripted(line = MISSING)
        machine.start()
        setup.finished(Action.PROBE)
        val state = setup.ready()
        assertTrue(state.canInstall)
        assertTrue(state.replaces)
        assertEquals(fixtureRelease.arm64.size, state.facts.size)
        server.behaviour = peer.behind()
        assertEquals(Outcome.Installed("1.2.3"), setup.install())
        machine.state.first { it is MachineState.Connected }
        assertEquals(listOf("probe", "probe", "stage", "stopped", "probe"), scripts.calls)
    }

    @Test
    fun returningSoonAfterAnInstallConnectsWithoutOfferingRepair() = loopback {
        val connections = MachineConnections(phone.scope, phone.parts())
        val entry = phone.entry(server.address)
        connections.update(listOf(entry))
        val connection = checkNotNull(connections.get(entry.id))
        val installer = MachineSetup(connection, phone.scope, fixtureRelease)
        scripts.probe = facts("none")
        server.behaviour = scripted(line = MISSING)
        connections.appVisible()
        installer.finished(Action.PROBE)
        scripts.before = { command, _ -> if (command == "stopped") connections.appHidden() }
        server.behaviour = protocol("1.2.3").behind()
        assertEquals(Outcome.Installed("1.2.3"), installer.install())
        delay(10.seconds)
        assertTrue(connection.state.value is MachineState.NotInstalled)
        connections.appVisible()
        withTimeout(5.seconds) {
            connection.state.first { it is MachineState.Connected }
            installer.setupState.first { it is SetupState.Ready && it.status == Status.CURRENT }
        }
    }

    private suspend fun broken(
        text: String = FACTS + "incomplete=yes\n",
        line: String = MISSING,
    ): SetupState.Ready {
        scripts.probe = text
        server.behaviour = scripted(line = line)
        machine.start()
        setup.finished(Action.PROBE)
        return setup.ready().also {
            assertEquals(Status.REPAIR, it.status)
            assertTrue(it.canInstall)
            assertFalse(it.canUpdate)
        }
    }

    @Test
    fun damagedFilesUseTheStoppedInstallerAndReconnect() = loopback {
        val offer = broken()
        assertTrue(offer.message!!.contains("missing or damaged"))
        server.behaviour = peer.behind()
        assertEquals(Outcome.Installed("1.2.3"), setup.install(offer))
        machine.state.first { it is MachineState.Connected }
        assertEquals(listOf("probe", "probe", "stage", "probe", "stopped", "probe"), scripts.calls)
    }

    @Test
    fun aStoppedOlderServerAfterAnInterruptedUpdateCanBeRepaired() = loopback {
        val offer =
            broken(
                facts().replace("result=none", "result=failed 1.2.3 Could not start"),
                "WHALESHARK-ATTACH 1 not-running",
            )
        assertTrue(offer.message!!.contains("update"))
        server.behaviour = peer.behind()
        assertEquals(Outcome.Installed("1.2.3"), setup.install(offer))
        machine.state.first { it is MachineState.Connected }
        assertTrue("stopped" in scripts.calls)
    }

    @Test
    fun aRunningServiceBlocksRepair() = loopback {
        val offer = broken()
        scripts.failure = "stopped" to 5
        assertEquals(5, setup.install(offer).refusal().step?.exit)
        assertFalse("install" in scripts.calls)
    }

    @Test
    fun aRepairCannotOverwriteANewerServerOrRaceAnUpdate() = loopback {
        val offer = broken()
        scripts.before = { command, _ -> if (command == "stage") scripts.probe = facts("5.0.0") }
        setup.install(offer).refusal()
        assertEquals(Status.NEWER, setup.ready().status)
        assertFalse("stopped" in scripts.calls)
        scripts.probe = FACTS
        scripts.told("0123456789ab person install 1.2.3")
        setup.probe()
        assertFalse(setup.ready().canInstall)
    }

    @Test
    fun aProgramThatExitsWithAnErrorCanBeRepairedEvenWhenReadable() = loopback {
        scripts.probe = FACTS
        server.behaviour = scripted(line = null, exit = 1)
        machine.start()
        setup.finished(Action.PROBE)
        val offer = setup.ready()
        assertEquals(Status.REPAIR, offer.status)
        server.behaviour = peer.behind()
        assertEquals(Outcome.Installed("1.2.3"), setup.install(offer))
    }

    @Test
    fun aFailedReconnectChecksAgainAfterAHealthyProbe() = loopback {
        scripts.probe = FACTS
        live()
        scripts.probe = FACTS + "incomplete=yes\n"
        server.behaviour = scripted(line = null, exit = 0)
        machine.retryAfterChange(machine.currentAttach)
        setup.setupState.first { it is SetupState.Ready && it.facts.incomplete }
        setup.finished(Action.PROBE)
        assertEquals(Status.REPAIR, setup.ready().status)
    }

    @Test
    fun anAttachWithoutAnExitErrorNeedsEvidenceFromTheProbe() = loopback {
        scripts.probe = FACTS + "incomplete=yes\n"
        server.behaviour = scripted(line = null, exit = 0)
        machine.start()
        setup.finished(Action.PROBE)
        assertTrue(machine.state.value is MachineState.Failed)
        val offer = setup.ready()
        assertEquals(Status.REPAIR, offer.status)
        scripts.probe = FACTS
        setup.install(offer).refusal()
        assertFalse(setup.ready().canInstall)
        assertFalse("stage" in scripts.calls)
    }

    @Test
    fun aChangedKeyDuringRepairStopsBeforeInstallation() = loopback {
        val offer = broken()
        scripts.before = { command, _ ->
            if (command == "stage")
                phone.knownHosts.trust(machine.entry.id, server.address, hostKeyOf(ed25519Pair()))
        }
        assertTrue(setup.install(offer).refusal().reason is NeedsPersonReason.HostKeyChanged)
        assertFalse("stopped" in scripts.calls)
        assertEquals(SetupState.Unknown, setup.setupState.value)
    }

    @Test
    fun aRefusedSignInNeverStartsARepairProbe() = loopback {
        TestSshServer(auth = ServerAuth(password = "correct"), setup = scripts::respond).use {
            phone.pin(it)
            val owner = MachineConnection(phone.entry(it.address), phone.parts(), phone.scope)
            val engine = MachineSetup(owner, phone.scope, fixtureRelease)
            phone.prompts.onQuestion = { "wrong" }
            owner.connect()
            owner.state.first { state -> state is MachineState.NeedsPerson }
            assertNull(owner.currentAttach)
            engine.install().refusal()
            assertTrue(scripts.calls.isEmpty())
            phone.prompts.questions.clear()
            engine.cancel()
            owner.close()
        }
    }

    private suspend fun startsSlowly() {
        assertEquals(
            MachineState.Connecting(person = false, starting = true),
            machine.state.first {
                it !is MachineState.NotInstalled && it !is MachineState.Connected
            },
        )
        delay(1500)
        assertEquals(
            MachineState.Connecting(person = false, starting = true),
            machine.state.value,
        )
        server.behaviour = peer.behind()
        machine.state.first { it is MachineState.Connected }
    }

    @Test
    fun aServerThatStartsSlowlyAfterAnInstallIsShownAsStarting() = loopback {
        scripts.probe = facts("none")
        server.behaviour = scripted(line = MISSING)
        machine.start()
        setup.finished(Action.PROBE)
        server.behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running")
        setup.install()
        startsSlowly()
    }

    @Test
    fun aServerThatStartsSlowlyAfterAnUndoIsShownAsStarting() = loopback {
        live()
        setup.rollbackPreview()
        server.behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running")
        assertTrue(setup.rollback(setup.ready()) is Outcome.RolledBack)
        startsSlowly()
    }

    @Test
    fun aServerThatDoesNotRunAfterAFailedUndoIsNotRunning() = loopback {
        live()
        setup.rollbackPreview()
        server.behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running")
        scripts.failure = "rollback" to 1
        setup.rollback(setup.ready()).refusal()
        machine.state.first { it is MachineState.NotRunning }
    }

    @Test
    fun aServerThatAppearsByItselfIsReadAgain() = loopback {
        scripts.probe = facts("none")
        setup.probe()
        assertTrue(setup.ready().canInstall)
        scripts.probe = facts("1.2.3")
        machine.start()
        machine.state.first { it is MachineState.Connected }
        setup.setupState.first { it is SetupState.Ready && it.facts.current != null }
        assertEquals(listOf("probe", "probe"), scripts.calls)
    }

    @Test
    fun aServiceConnectingDuringStageNeedsAFullIdleCheck() = loopback {
        scripts.probe = facts("none")
        setup.probe()
        scripts.before = { command, _ ->
            if (command == "stage")
                runBlocking {
                    machine.start()
                    withTimeout(WAIT_SECONDS.seconds) {
                        machine.state.first { it is MachineState.Connected }
                    }
                }
        }
        assertTrue(setup.install() is Outcome.Installed)
        assertEquals(listOf("probe", "probe", "stage", "install", "probe"), scripts.calls)
        assertTrue(peer.requests.take(2).all { it.params.jsonObject.isEmpty() })
        assertTrue(peer.requests.size >= 2)
    }

    @Test
    fun changedFactsAndAFailedStageNeverInstall() = loopback {
        scripts.probe = facts("none")
        setup.probe()
        scripts.probe = facts()
        setup.install().refusal()
        assertFalse(scripts.calls.contains("stage"))
        scripts.probe = facts("none")
        setup.probe()
        scripts.failure = "stage" to 4
        assertEquals(4, setup.install().refusal().step?.exit)
        scripts.failure = "stopped" to 5
        assertEquals(5, setup.install().refusal().step?.exit)
        assertEquals(1, scripts.calls.count { it == "stopped" })
        assertEquals("probe", scripts.calls.last())
    }

    @Test
    fun badProbesAndAnUnknownKeyAreNeverMissingServers() = loopback {
        scripts.probe = "current=none\n"
        setup.probe().refusal()
        assertEquals(SetupState.Unknown, setup.setupState.value)
        setup.install().refusal()
        phone.knownHosts.forget(machine.entry.id, server.address)
        assertTrue(setup.probe().refusal().reason is NeedsPersonReason.HostKeyUnknown)
        assertEquals(SetupState.Unknown, setup.setupState.value)
        assertEquals(listOf("probe"), scripts.calls)
    }

    @Test
    fun aDroppedInstallHasAnUnknownOutcomeAndIsNeverReplayed() = loopback {
        live()
        scripts.before = { command, remote -> if (command == "install") remote.disconnect() }
        assertTrue(setup.update(true).refusal().step!!.unknown)
        assertEquals(listOf("probe", "probe", "stage", "install", "probe"), scripts.calls)
    }

    @Test
    fun theInstallerResultSurvivesAFailedRefreshAndAnAttachDrop() = loopback {
        live()
        scripts.before = { command, _ ->
            if (command == "install") {
                machine.close()
                scripts.failure = "probe" to 2
            }
        }
        assertEquals(Outcome.Installed(null), setup.update(true))
        assertNotNull(setup.progress.value.refreshFailure)
        assertEquals(SetupState.Unknown, setup.setupState.value)
        assertEquals(1, scripts.calls.count { it == "install" })
    }

    @Test
    fun onlyTheDisplayedOldServerAttemptCanSkipIdle() = loopback {
        for (old in listOf(protocol(major = 0).behind(), scripted(line = null, exit = 2))) {
            server.behaviour = old
            scripts.probe = facts()
            machine.connect()
            setup.setupState.first { it is SetupState.Ready && it.needsConfirmation }
            setup.finished(Action.PROBE)
            val first = setup.ready()
            assertFalse(first.canWait)
            assertFalse(first.canRollback)
            assertNotNull(first.confirmation)
            setup.update(true).refusal()
            setup.update(false, true, first).refusal()
            setup.rollbackPreview().refusal()
            machine.connect()
            setup.setupState.first {
                it is SetupState.Ready && it.needsConfirmation && it.reading !== first.reading
            }
            setup.finished(Action.PROBE)
            val next = setup.ready()
            setup.update(true, true, first).refusal()
            assertFalse(scripts.calls.contains("stage"))
            server.behaviour = peer.behind()
            assertEquals(Outcome.Installed("1.2.3"), setup.update(true, true, next))
            machine.state.first { it is MachineState.Connected }
            assertEquals(1, scripts.calls.count { it == "stage" })
            assertEquals(1, scripts.calls.count { it == "install" })
            machine.close()
            machine.state.first { it == MachineState.Idle }
            scripts.calls.clear()
        }
    }

    @Test
    fun rollbackWaitsForTheUpdateToBeCancelled() = loopback {
        scripts.told("0123456789ab itself wait 1.2.3")
        live()
        assertTrue(setup.rollbackPreview().refusal().message.contains("Cancel"))
        assertFalse(setup.ready().canRollback)
    }

    @Test
    fun rollbackKeepsThePlanWhileACloneRuns() = loopback {
        var busy = true
        peer.answer = {
            if (it.method == "server.activity")
                Reply.Success(it.id, Json.parseToJsonElement("""{"busy":$busy}""").jsonObject)
            else Reply.Success(it.id, directory(1))
        }
        live()
        setup.rollbackPreview()
        val shown = setup.ready()
        assertTrue(setup.rollback(shown).refusal().message.contains("Other work"))
        assertFalse("rollback" in scripts.calls)
        assertSame(shown.plan, setup.ready().plan)
        busy = false
        assertTrue(setup.rollback(shown) is Outcome.RolledBack)
    }

    @Test
    fun rollbackConsumesOnlyTheReviewedPlanAndReportsChangesOnFailure() = loopback {
        setup.cancel()
        setup = MachineSetup(machine, phone.scope, null)
        live()
        assertEquals(NO_RELEASE, setup.install().refusal().message)
        assertEquals(NO_RELEASE, setup.update(true).refusal().message)
        setup.rollback().refusal()
        setup.rollbackPreview()
        val first = setup.ready()
        assertEquals(DATE, first.plan?.restoresBackupFrom)
        scripts.preview = PREVIEW.replace("\"$DATE\"", "null")
        setup.rollback(first).refusal()
        assertNull(setup.ready().plan)
        assertTrue(setup.rollbackPreview() is Outcome.Reviewed)
        val next = setup.ready()
        setup.rollback(first).refusal()
        assertNotNull(setup.ready().plan)
        scripts.failure = "rollback" to 1
        val failure = setup.rollback(next).refusal()
        assertEquals("1.0.0", failure.step?.change?.to)
        assertEquals(1, failure.step?.exit)
        assertEquals(1, scripts.calls.count { it == "rollback" })
        assertEquals("probe", scripts.calls.last())
        assertNull(setup.ready().plan)
    }

    @Test
    fun previewFailureOrReconnectDiscardsThePlan() = loopback {
        live()
        setup.rollbackPreview()
        scripts.failure = "preview" to 10
        assertEquals(10, setup.rollbackPreview().refusal().step?.exit)
        assertNull(setup.ready().plan)
        scripts.failure = null
        setup.rollbackPreview()
        val shown = setup.ready()
        machine.retryAfterChange(machine.currentAttach!!)
        machine.state.first { it is MachineState.Connected && it.connectionNumber == 1L }
        setup.rollback(shown).refusal()
        assertFalse(scripts.calls.contains("rollback"))
    }

    @Test
    fun lingeringDoesNotNeedAReleaseAndOnlyProbesAfterSuccess() = loopback {
        setup.cancel()
        setup = MachineSetup(machine, phone.scope, null)
        assertEquals(Outcome.Enabled, setup.enableLinger())
        scripts.failure = "linger" to 1
        assertTrue(setup.enableLinger().refusal().message.contains("administrator"))
        assertEquals(listOf("linger", "probe", "linger"), scripts.calls)
    }

    @Test
    fun screenCancellationLeavesTheJobAndOnePendingProbe() = loopback {
        val blocked = CompletableDeferred<RemoteCommand>()
        scripts.before = { _, remote ->
            if (blocked.complete(remote)) remote.awaitExit()
        }
        val screen = async { setup.probe(true) }
        val remote = blocked.await()
        screen.cancelAndJoin()
        val attempts = List(40) { async(start = CoroutineStart.UNDISPATCHED) { setup.probe() } }
        assertEquals("Setup is already running on Workbench.", setup.install().refusal().message)
        remote.exit(0)
        attempts.forEach { assertTrue(it.await() is Outcome.Checked) }
        assertEquals(listOf("probe", "probe"), scripts.calls)
    }

    @Test
    fun aNewAttachDuringTheConfirmedStageVoidsTheException() = loopback {
        scripts.probe = facts("none")
        server.behaviour = scripted(line = null, exit = 2)
        machine.start()
        setup.finished(Action.PROBE)
        val shown = setup.ready()
        assertTrue(shown.needsConfirmation)
        server.behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running")
        scripts.before = { command, _ ->
            if (command == "stage")
                runBlocking {
                    machine.connect()
                    withTimeout(WAIT_SECONDS.seconds) {
                        machine.state.first { it is MachineState.NotRunning }
                    }
                }
        }
        setup.update(true, true, shown).refusal()
        assertFalse(setup.ready().needsConfirmation)
        assertFalse("install" in scripts.calls)
    }

    @Test
    fun losingTheDownloadNeedsANewPersonStage() = loopback {
        live()
        scripts.before = { command, remote -> if (command == "stage") remote.disconnect() }
        assertTrue(setup.update(true).refusal().step!!.unknown)
        assertFalse("install" in scripts.calls)
        scripts.before = { _, _ -> }
        assertTrue(setup.update(true) is Outcome.Installed)
        assertEquals(2, scripts.calls.count { it == "stage" })
    }

    @Test
    fun rollbackRechecksBothVersionsAndTheBackupAndReportsAnInterruptedRun() = loopback {
        live()
        for (changed in
            listOf(
                PREVIEW.replace("2.0.0", "3.0.0"),
                PREVIEW.replace("1.0.0", "1.1.0"),
                PREVIEW.replace(DATE, "20240301T000000Z"),
            )) {
            scripts.preview = PREVIEW
            setup.rollbackPreview()
            scripts.preview = changed
            setup.rollback(setup.ready()).refusal()
            assertNull(setup.ready().plan)
            assertFalse("rollback" in scripts.calls)
        }
        scripts.preview = "invalid"
        setup.rollbackPreview().refusal()
        assertNull(setup.ready().plan)
        scripts.preview = PREVIEW
        setup.rollbackPreview()
        scripts.before = { command, remote -> if (command == "rollback") remote.disconnect() }
        assertTrue(setup.rollback(setup.ready()).refusal().step!!.unknown)
        assertEquals(1, scripts.calls.count { it == "rollback" })
        assertEquals("probe", scripts.calls.last())
    }

    @Test
    fun cancellingTheOwnerDiscardsTheStageAndLateResults() = loopback {
        live()
        val staged = CompletableDeferred<RemoteCommand>()
        scripts.before = { command, remote ->
            if (command == "stage") {
                staged.complete(remote)
                remote.awaitExit()
            }
        }
        val action = async { setup.update(false) }
        val command = staged.await()
        setup.cancel()
        command.exit(0)
        assertEquals(Outcome.Cancelled, action.await())
        assertEquals(SetupState.Unknown, setup.setupState.value)
        assertEquals(Progress(), setup.progress.value)
        val replacement = MachineSetup(machine, phone.scope, fixtureRelease)
        assertEquals(SetupState.Unknown, replacement.setupState.value)
        replacement.cancelUpdate().refusal()
        assertFalse("install" in scripts.calls)
    }

    @Test
    fun anInstallCanBeCancelledUntilItChangesTheComputer() = loopback {
        scripts.probe = facts("none")
        assertTrue(setup.probe() is Outcome.Checked)
        setup.cancelInstall().refusal()
        val staged = CompletableDeferred<RemoteCommand>()
        scripts.before = { command, remote ->
            if (command == "stage") {
                staged.complete(remote)
                remote.awaitExit()
            }
        }
        val first = async { setup.install(setup.ready()) }
        val command = staged.await()
        assertEquals(Outcome.Cancelled, setup.cancelInstall())
        command.exit(0)
        assertEquals(Outcome.Cancelled, first.await())
        assertFalse(setup.progress.value.canCancel)
        assertFalse(scripts.calls.any { it == "install" || it == "stopped" })
        val changing = CompletableDeferred<Outcome>()
        scripts.before = { name, _ ->
            if (name == "stopped") changing.complete(runBlocking { setup.cancelInstall() })
        }
        assertTrue(setup.install(setup.ready()) is Outcome.Installed)
        changing.await().refusal()
    }

    @Test
    fun aRollbackToADifferentVersionIsNotTheReviewedChange() = loopback {
        live()
        scripts.preview = PREVIEW.replace("1.0.0", "1.1.0")
        assertTrue(setup.rollbackPreview() is Outcome.Reviewed)
        val outcome = setup.rollback(setup.ready())
        assertTrue(outcome is Outcome.UnexpectedRollback)
        assertEquals("1.1.0", (outcome as Outcome.UnexpectedRollback).reviewed.to)
        assertEquals("1.0.0", outcome.change.to)
        assertTrue(outcome.message.contains(outcome.change.message))
        assertEquals(1, scripts.calls.count { it == "rollback" })
        assertEquals("probe", scripts.calls.last())
    }

    private fun executeRollback(record: String, unexpected: Boolean) = loopback {
        live()
        scripts.rolled = record
        assertTrue(setup.rollbackPreview() is Outcome.Reviewed)
        val result = setup.rollback(setup.ready())
        if (unexpected) assertTrue(result is Outcome.UnexpectedRollback)
        else assertTrue(result is Outcome.RolledBack)
    }

    @Test
    fun rollbackReportsAnUnexpectedStartingVersion() =
        executeRollback(ROLLED.replace("2.0.0", "2.1.0"), unexpected = true)

    @Test
    fun rollbackReportsAnUnexpectedBackup() =
        executeRollback(ROLLED.replace(DATE, "20240228T235959Z"), unexpected = true)

    @Test fun rollbackConfirmsTheReviewedChange() = executeRollback(ROLLED, unexpected = false)
}
