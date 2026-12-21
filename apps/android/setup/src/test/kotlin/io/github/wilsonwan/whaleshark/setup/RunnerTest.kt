package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.*
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import org.junit.Assert.*
import org.junit.Test

class RunnerTest : SetupFixture() {
    private fun reply(out: String, err: String = "", code: Int = 0) {
        server.setup = {
            it.input()
            it.write(out)
            it.stderr.write(err.encodeToByteArray())
            it.stderr.flush()
            code
        }
    }

    @Test
    fun independentMarkersAndExitStatus() = loopback {
        connected {
            server.setup = {
                it.input()
                it.write("x".repeat(65535) + "\nWHALE")
                it.stderr.write(("y".repeat(65535) + "\nWHALE").encodeToByteArray())
                it.stderr.flush()
                it.write("SHARK-SETUP\n" + FACTS)
                it.stderr.write("SHARK-SETUP\ndiagnostic".encodeToByteArray())
                it.stderr.flush()
                2
            }
            val usage = probe {}.failure()
            assertEquals(2, usage.exit)
            assertTrue(usage.message.contains("diagnostic"))
            assertFalse(usage.unknown)
            reply(MARKER + FACTS, "private prompt", 2)
            assertFalse(probe {}.failure().message.contains("private"))
            reply(MARKER + FACTS, "private prompt")
            assertEquals("Linux", probe {}.success().os)
            reply(FACTS, MARKER)
            assertTrue(probe {}.failure().unknown)
            reply(MARKER + FACTS, "", 255)
            assertTrue(probe {}.failure().unknown)
            reply(MARKER + "x".repeat(65536) + FACTS)
            assertEquals(0, probe {}.failure().exit)
            reply(MARKER + "STEP download\nSTAGED /ok\npartial")
            assertEquals(Step.DOWNLOAD, stage(Cpu.X64) {}.failure().step)
            reply(MARKER + "STAGED /ok\n", code = 1)
            assertEquals(1, stage(Cpu.X64) {}.failure().exit)
        }
        assertEquals(1, server.authCalls.get())
        assertFalse(phone.log.text().contains("private"))
        for (error in listOf(true, false)) {
            val noise = "x".repeat(65536) + "\n" + MARKER
            reply(if (error) MARKER + FACTS else noise + FACTS, if (error) noise else "")
            assertTrue(connected { probe {} }.failure().message.contains("64 KiB"))
        }
    }

    @Test
    fun emptyBuildRunsOnlyTheReleaseIndependentCommands() = loopback {
        reply(MARKER + "STAGED /trusted\n")
        val staged = connected { stage(Cpu.ARM64) {}.success() }
        connected(release = null) {
            val message = "This build of the app carries no server release."
            assertEquals(message, stage(Cpu.X64) { error("launch") }.failure().message)
            assertEquals(message, install(staged, false) { error("launch") }.failure().message)
            reply(MARKER + FACTS)
            assertNull(probe {}.success().size)
            reply(MARKER + PREVIEW)
            assertEquals(DATE, rollbackPreview {}.success().restoresBackupFrom)
            reply(MARKER + ROLLED)
            assertEquals(DATE, rollback {}.success().restoredBackup)
            reply(MARKER + "x".repeat(4097))
            enableLinger {}.success()
            reply(MARKER, code = 255)
            assertTrue(enableLinger {}.failure().unknown)
        }
        assertEquals(6, server.channelRequests.size)
    }

    @Test
    fun aStageBelongsToOneVerifiedMachineAndReleaseAcrossSignIns() = loopback {
        reply(MARKER + "STAGED /$(oops) ' x\n")
        val stage = connected { stage(Cpu.ARM64) {}.success() }
        val second = connected { stage(Cpu.ARM64) {}.success() }
        assertNotEquals(stage.run, second.run)
        assertTrue(Regex("[a-f0-9]{12}").matches(stage.run))
        assertEquals(Cpu.ARM64, stage.cpu)
        assertFalse(connected(owner = newMachine()) { install(stage, false) {} }.failure().launched)
        assertFalse(
            connected(release = wrongRelease) { install(stage, true) {} }.failure().launched
        )
        assertEquals(2, server.channelRequests.size)
        val sent = CompletableDeferred<ByteArray>()
        server.setup = {
            sent.complete(it.input())
            it.write(MARKER)
            0
        }
        connected(required = stage.target) { install(stage, true) {}.success() }
        assertArrayEquals(fixtureRelease.arm64.installIfStopped.input(stage.run), sent.await())
    }

    @Test
    fun aDroppedConnectionDoesNotStartAnInstall() = loopback {
        reply(MARKER + "STAGED /stage\n")
        connected {
            val staged = stage(Cpu.X64) {}.success()
            server.cutConnections()
            server.awaitNoSessions()
            assertFalse(install(staged, false) {}.failure().launched)
            assertEquals(Cpu.X64, staged.cpu)
        }
        assertEquals(1, server.channelRequests.size)
        assertEquals(1, server.sessionsOpened.get())
    }

    @Test
    fun checkRefusalSendsNothingAndAHiddenPinChangeStopsLaunch() = loopback {
        val received = CompletableDeferred<Int>()
        server.setup = {
            val first =
                try {
                    it.stdin.read()
                } catch (_: IOException) {
                    -1
                }
            received.complete(first)
            0
        }
        assertEquals(RunResult.Refused(Step.PROBE), connected { probe { error("private reason") } })
        assertEquals(-1, received.await())
        connected {
            phone.knownHosts.forget(target.id, target.address)
            assertTrue(probe { error("launch") }.failure().targetLost)
        }
        val result = machine.withSetup(false) { error("unknown key") }
        assertTrue(result is SetupResult.Failed && result.failure is AttachResult.NeedsPerson)
        assertFalse(phone.log.text().contains("private reason"))
    }

    @Test
    fun cancellationAndMissingStatusAreNeverReplayed() = loopback {
        server.setup = {
            it.input()
            it.write(MARKER + FACTS)
            it.exitBySignal()
            it.awaitExit()
        }
        val failure = connected { probe {} }.failure()
        assertTrue(failure.unknown)
        assertTrue(failure.launched)
        val started = CompletableDeferred<Unit>()
        server.setup = {
            it.input()
            started.complete(Unit)
            it.awaitExit()
        }
        val call = async { connected { probe {} } }
        started.await()
        call.cancelAndJoin()
        assertTrue(call.isCancelled)
        server.awaitNoSessions()
        assertEquals(2, server.channelRequests.size)
    }

    @Test
    fun markerTextInsideALoginLineCannotIntroduceAProbe() = loopback {
        reply("welcome " + MARKER + FACTS)
        assertTrue(connected { probe {} }.failure().unknown)
    }

    @Test
    fun loginLinesCannotSupplyProgressOrDiagnostics() = loopback {
        val steps = mutableListOf<Step>()
        val login = "welcome " + MARKER + "STEP install\nprivate profile\n"
        reply(login + MARKER + "STEP download\n", login + MARKER + "real diagnostic", 1)
        val failure = connected(progress = steps::add) { stage(Cpu.X64) {} }.failure()
        assertEquals(listOf(Step.SPACE, Step.DOWNLOAD), steps)
        assertFalse(failure.message.contains("private"))
        assertTrue(failure.message.endsWith("real diagnostic"))
        reply(MARKER + FACTS, login, 2)
        assertFalse(connected { probe {} }.failure().message.contains("private"))
    }

    @Test
    fun aBannerSuffixCannotBypassThePreambleBound() = loopback {
        val banner = "welcome " + MARKER + "x".repeat(65536) + "\n"
        reply(banner + MARKER + "STAGED /ok\n")
        val failure = connected { stage(Cpu.X64) {} }.failure()
        assertTrue(failure.message.contains("64 KiB"))
        assertTrue(failure.launched)
        assertTrue(failure.unknown)
    }

    @Test
    fun aSecondMarkerLineInvalidatesEitherStream() = loopback {
        for (error in listOf(false, true)) {
            val steps = mutableListOf<Step>()
            val duplicate = MARKER + "profile\n" + MARKER + "STEP install\nSTAGED /ok\n"
            reply(
                if (error) MARKER + "STAGED /ok\n" else duplicate,
                if (error) duplicate else MARKER,
            )
            val result = connected(progress = steps::add) { stage(Cpu.X64) {} }.failure()
            assertTrue(result.message.contains("Invalid setup output"))
            assertFalse(result.message.contains("profile"))
            assertTrue(result.launched)
            assertTrue(result.unknown)
            assertFalse(Step.INSTALL in steps)
        }
    }

    @Test
    fun aDownloadOfAnArchiveThatIsGoneSaysTheBuildIsTooOld() = loopback {
        val asked = mutableListOf<String>()
        val gone: suspend (String) -> Boolean = {
            asked += it
            true
        }
        reply(MARKER + "STEP download\nSTEP cleanup\n", MARKER + "curl: (22) 404", 1)
        val failure = connected(gone = gone) { stage(Cpu.ARM64) {} }.failure()
        assertEquals(TOO_OLD, failure.message)
        assertEquals(Step.DOWNLOAD, failure.step)
        assertEquals(1, failure.exit)
        assertEquals(listOf(fixtureRelease.arm64.url), asked)
        reply(MARKER + "STEP download\n", MARKER + "curl: (6) offline", 1)
        val kept = connected(gone = { false }) { stage(Cpu.X64) {} }.failure()
        assertTrue(kept.message.contains("Could not stage the server."))
        assertTrue(kept.message.endsWith("curl: (6) offline"))
        reply(MARKER + "SPACE 10 /data\n", "", 1)
        assertTrue(
            connected(gone = gone) { stage(Cpu.X64) {} }.failure().message.contains("700 MiB")
        )
        reply(MARKER + "STEP download\nSTEP verify\n", "", 1)
        assertEquals(Step.VERIFY, connected(gone = gone) { stage(Cpu.X64) {} }.failure().step)
        reply(MARKER + "STEP download\n", "", 255)
        assertTrue(connected(gone = gone) { stage(Cpu.X64) {} }.failure().unknown)
        assertEquals(1, asked.size)
    }
}
