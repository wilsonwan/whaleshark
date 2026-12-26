package io.github.wilsonwan.whaleshark.setup

import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class ScriptsTest : SetupFixture() {
    private lateinit var shell: ShellFixture

    @Before
    fun prepare() {
        shell = ShellFixture(temporary.newFolder(), server)
    }

    @Test
    fun probeFindsTheCurrentVersionWithoutNodeInTheXdgDataFolder() = loopback {
        val version = fixtureRelease.version
        val program = File(shell.env.getValue("XDG_DATA_HOME"), "whaleshark/server")
        assertTrue(program.resolve(version).mkdirs())
        Files.createSymbolicLink(program.resolve("current").toPath(), Path.of(version))
        connected {
            shell.expect("probe")
            val facts = probe {}.success()
            assertEquals(version, facts.current?.text)
            assertTrue(facts.incomplete)
        }
    }

    @Test
    fun anAbandonedInstallGivesWayToAStoppedRepair() = loopback {
        val job = shell.program.resolve(".update-0123456789ab")
        assertTrue(job.mkdirs())
        job.resolve("job").writeText("${fixtureRelease.version} person\n")
        job.resolve("state").writeText("install")
        Files.createSymbolicLink(shell.program.resolve(".update").toPath(), Path.of(job.name))
        val current = shell.program.resolve("current").toPath()
        Files.createSymbolicLink(current, Path.of("1.0.0"))
        connected {
            shell.expect("probe")
            val facts = probe {}.success()
            assertNull(facts.update)
            assertEquals(UpdateResult.Outcome.FAILED, facts.result?.outcome)
            assertTrue(facts.incomplete)
            shell.expect("stage")
            val staged = stage(Cpu.X64) {}.success()
            shell.env["STATE"] = "inactive"
            shell.env["STATUS"] = "3"
            shell.expect("installIfStopped")
            install(staged, true) {}.success()
            assertEquals(fixtureRelease.version, Files.readSymbolicLink(current).toString())
            assertTrue(job.isDirectory)
        }
    }

    @Test
    fun oneSignInRunsEveryOperationWithIsolatedPrograms() = loopback {
        val steps = mutableListOf<Step>()
        var launches = 0
        val check = {
            launches++
            Unit
        }
        connected(progress = steps::add) {
            shell.expect("probe")
            val info = probe(check).success()
            assertNull(info.current)
            assertNull(info.missing)
            assertEquals(Cpu.X64, info.cpu)
            assertEquals(716800L, info.free)
            shell.expect("stage")
            val stage = stage(Cpu.X64, check).success()
            val dir = shell.folder(stage)
            assertEquals(
                "rwx------",
                PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.toPath())),
            )
            assertFalse(Files.isSymbolicLink(dir.resolve(".active").toPath()))
            shell.expect("install")
            install(stage, false, check).success()
            assertFalse(dir.exists())
            shell.expect("preview")
            assertEquals(DATE, rollbackPreview(check).success().restoresBackupFrom)
            shell.expect("rollback")
            assertEquals(DATE, rollback(check).success().restoredBackup)
            shell.expect("linger")
            enableLinger(check).success()
            shell.env["ENABLE"] = "1"
            shell.expect("linger")
            assertEquals(
                "box needs an administrator for this. Run sudo loginctl enable-linger <user> on box, then press Check again.",
                enableLinger(check).failure().message,
            )
        }
        assertEquals(
            listOf(
                Step.PROBE,
                Step.SPACE,
                Step.DOWNLOAD,
                Step.VERIFY,
                Step.UNPACK,
                Step.INSTALL,
                Step.CLEANUP,
                Step.PREVIEW,
                Step.ROLLBACK,
                Step.LINGER,
                Step.LINGER,
            ),
            steps,
        )
        assertEquals(7, launches)
        assertEquals(1, server.authCalls.get())
        assertEquals(7, server.channelRequests.size)
        assertEquals(
            listOf(
                "lib/main.js install",
                "lib/main.js rollback --dry-run --json",
                "lib/main.js rollback --json",
            ),
            shell.calls.filter { it.startsWith("lib/") },
        )
        assertEquals(2, shell.calls.count { it.contains("enable-linger") })
        assertFalse(shell.calls.any { it.contains("sudo") || it.contains("is-active") })
    }

    @Test
    fun wgetAndTheServiceGuardOnArm() = loopback {
        assertTrue(shell.bin.resolve("curl").delete())
        connected {
            shell.expect("probe", Cpu.ARM64)
            val probe = probe {}.success()
            assertEquals("wget", probe.fetch)
            assertEquals(Cpu.ARM64, probe.cpu)
            val allowed = listOf("3:inactive", "3:failed", "4:inactive", "4:unknown")
            for (state in
                allowed +
                    listOf("0:active", "1:inactive", "3:unknown", "4:failed", "3:", "0:inactive")) {
                shell.env["STATUS"] = state.substringBefore(':')
                shell.env["STATE"] = state.substringAfter(':')
                shell.expect("stage", Cpu.ARM64)
                val staged = stage(Cpu.ARM64) {}.success()
                val calls = shell.calls.size
                shell.expect("installIfStopped", Cpu.ARM64)
                val result = install(staged, true) {}
                if (state in allowed) result.success() else assertEquals(5, result.failure().exit)
                assertEquals(
                    state in allowed,
                    shell.calls.drop(calls).contains("lib/main.js install"),
                )
                assertFalse(shell.folder(staged).exists())
            }
        }
    }

    @Test
    fun failureKeepsTheInstallStepBeforeCleanup() = loopback {
        connected {
            for ((code, reason) in
                mapOf(
                    1 to "service and executable",
                    2 to "installer rejected",
                    4 to "folder is unusable",
                    5 to "Cannot replace",
                    8 to "box already runs a newer server.",
                    7 to "Installation failed.",
                )) {
                shell.expect("stage")
                val staged = stage(Cpu.X64) {}.success()
                shell.env["INSTALL_EXIT"] = code.toString()
                shell.expect("install")
                val failure = install(staged, false) {}.failure()
                assertEquals(Step.INSTALL, failure.step)
                assertEquals(code, failure.exit)
                assertTrue(failure.message.contains(reason))
                assertFalse(shell.folder(staged).exists())
            }
        }
    }

    @Test
    fun aServerThatCannotStartIsNotInstalled() = loopback {
        connected {
            shell.expect("stage")
            val staged = stage(Cpu.X64) {}.success()
            shell.env["NODE_EXIT"] = "127"
            shell.expect("install")
            val failure = install(staged, false) {}.failure()
            assertTrue(
                failure.message.contains(
                    "The server cannot start on box, so nothing was installed."
                )
            )
            assertFalse(shell.calls.contains("lib/main.js install"))
            assertFalse(shell.folder(staged).exists())
        }
    }

    @Test
    fun aDownloadWithoutCertificatesSaysWhatToInstall() = loopback {
        shell.env["DOWNLOAD"] = "77"
        shell.expect("stage")
        val failure = connected { stage(Cpu.X64) {} }.failure()
        assertTrue(failure.message.contains("install the package ca-certificates, then try again"))
    }

    @Test
    fun theRightChecksumCannotMakeUpForAShortDownload() = loopback {
        assertEquals(fixtureRelease.x64.size + 1, shortRelease.x64.size)
        assertEquals(fixtureRelease.x64.sha256, shortRelease.x64.sha256)
        shell.expect("stage", key = "short")
        val result = connected(release = shortRelease) { stage(Cpu.X64) {} }.failure()
        assertEquals(Step.VERIFY, result.step)
        assertTrue(result.message.contains("did not match the checksum"))
        assertTrue(shell.program.list()!!.isEmpty())
    }

    @Test
    fun downloadLimitsAndVerificationPrecedeUnpacking() = loopback {
        val good = resource("x64.tar.gz")
        val steps = mutableListOf<Step>()
        connected(progress = steps::add) {
            shell.env["FREE"] = "716799"
            shell.expect("stage")
            assertEquals(
                "box needs 700 MiB free in ${shell.program}; it has 716799 KiB.",
                stage(Cpu.X64) {}.failure().message,
            )
            assertFalse(shell.calls.any { it.startsWith("curl ") })
            shell.env.remove("FREE")
            for (bytes in
                listOf(
                    good + 1.toByte(),
                    good.copyOf(good.size - 1),
                    good.clone().also { it[0] = 0 },
                )) {
                shell.expect("stage", bytes = bytes)
                val result = stage(Cpu.X64) {}.failure()
                assertTrue(result.message.contains("did not match the checksum"))
                assertEquals(
                    if (bytes.size > good.size) Step.DOWNLOAD else Step.VERIFY,
                    result.step,
                )
            }
            shell.env["DOWNLOAD"] = "1"
            shell.expect("stage")
            assertTrue(stage(Cpu.X64) {}.failure().message.contains("Only HTTPS"))
            shell.env["DOWNLOAD"] = "8"
            assertTrue(shell.bin.resolve("curl").delete())
            shell.expect("stage")
            assertTrue(stage(Cpu.X64) {}.failure().message.contains("wget exit code 8"))
            shell.env.remove("DOWNLOAD")
            shell.env["REDIRECT"] = "http://invalid"
            shell.expect("stage")
            assertTrue(stage(Cpu.X64) {}.failure().message.contains("Only HTTPS"))
            val padding = 8192 - "Location: http://invalid\n".length - 1
            shell.env["HEADER"] = padding.toString()
            shell.expect("stage")
            assertTrue(stage(Cpu.X64) {}.failure().message.contains("Only HTTPS"))
            shell.env["HEADER"] = (padding + 1).toString()
            shell.expect("stage")
            assertFalse(stage(Cpu.X64) {}.failure().message.contains("Only HTTPS"))
            shell.env.remove("HEADER")
            shell.env["REDIRECT"] = fixtureRelease.x64.url
            val before = shell.calls.size
            shell.expect("stage")
            assertEquals(Step.DOWNLOAD, stage(Cpu.X64) {}.failure().step)
            assertEquals(11, shell.calls.drop(before).count { it.startsWith("wget ") })
            assertFalse(steps.contains(Step.UNPACK))
            assertTrue(shell.program.list()!!.isEmpty())
        }
        shell.env.remove("REDIRECT")
        shell.expect("stage", key = "wrong", bytes = resource("arm64.tar.gz"))
        val wrong = connected(release = wrongRelease) { stage(Cpu.X64) {}.failure() }
        assertEquals(Step.UNPACK, wrong.step)
        assertEquals(4, wrong.exit)
    }

    @Test
    fun neverInstallThroughLinksOrWhileClaimed() = loopback {
        connected {
            for (unsafe in listOf("active", "mode", "node", "bundle", "stage")) {
                shell.expect("stage")
                val stage = stage(Cpu.X64) {}.success()
                val dir = shell.folder(stage)
                val bundle = dir.listFiles()!!.single()
                when (unsafe) {
                    "active" ->
                        Files.createSymbolicLink(dir.resolve(".active").toPath(), Path.of("1"))
                    "mode" ->
                        Files.setPosixFilePermissions(
                            dir.toPath(),
                            PosixFilePermissions.fromString("rwxr-x---"),
                        )
                    "node" -> linkInstead(bundle.resolve("node"))
                    "bundle" -> linkInstead(bundle)
                    "stage" -> linkInstead(dir)
                }
                shell.expect("install")
                assertEquals(4, install(stage, false) {}.failure().exit)
            }
            Files.setPosixFilePermissions(
                shell.program.toPath(),
                PosixFilePermissions.fromString("rwxrwx---"),
            )
            shell.expect("stage")
            assertTrue(stage(Cpu.X64) {}.failure().message.contains("Unsafe program folder"))
            assertFalse(shell.calls.contains("lib/main.js install"))
        }
    }

    private fun linkInstead(file: File) {
        val saved = file.resolveSibling(file.name + "-real")
        check(file.renameTo(saved))
        Files.createSymbolicLink(file.toPath(), saved.toPath())
    }

    @Test
    fun onlySafeAbandonedStagesOverAnHourOldAreCleaned() = loopback {
        fun old(id: String, age: Long, owner: String? = null): File {
            val dir = shell.program.resolve(".stage-" + id.repeat(12))
            check(dir.mkdirs())
            if (owner != null)
                Files.createSymbolicLink(dir.resolve(".active").toPath(), Path.of(owner))
            check(dir.setLastModified((shell.now - age) * 1000))
            return dir
        }
        val hour = old("1", 3600)
        val abandoned = old("2", 3601)
        val dead = old("3", 3601, "999999999")
        val active = old("4", 3601, ProcessHandle.current().pid().toString())
        val unsafe = old("5", 3601)
        Files.setPosixFilePermissions(unsafe.toPath(), PosixFilePermissions.fromString("rwxrwx---"))
        shell.expect("stage")
        connected { stage(Cpu.X64) {}.success() }
        assertTrue(hour.exists())
        assertTrue(active.exists())
        assertTrue(unsafe.exists())
        assertFalse(abandoned.exists())
        assertFalse(dead.exists())
    }
}
