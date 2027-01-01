package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

class ServerSettingsTest {
    private suspend fun TestScope.connected(): Pair<FakeMachine, MachineSessions> {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.settings()))
        val machine =
            MachineSessions(
                fake,
                "desk",
                backgroundScope,
                MutableStateFlow(null),
                ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler)),
                clock = testScheduler.timeSource,
            )
        fake.connect()
        testScheduler.runCurrent()
        return fake to machine
    }

    @Test
    fun anOlderConnectionGetsNeitherTitleFieldEvenIfAnEditorWasAlreadyOpen() = runTest {
        val (fake, machine) = connected()
        var refused: String? = null
        machine.serverSettings.save(SettingsChange(titleInstructions = "Use German."))
        machine.projects.setTitleInstructions("p", "Use uppercase.") { refused = it }
        testScheduler.runCurrent()
        assertEquals("Update the server to set instructions for session titles.", refused)
        assertEquals(refused, machine.serverSettings.failure)
        assertTrue(fake.params("settings.update").isEmpty())
        assertTrue(fake.params("projects.setChoices").isEmpty())
        machine.serverSettings.save(SettingsChange(keepAwake = false))
        testScheduler.runCurrent()
        assertEquals(setOf("keepAwake"), fake.params("settings.update").single().keys)
    }

    @Test
    fun aStaleArchiveEditorCannotWriteToAnOlderConnection() = runTest {
        val (fake, machine) = connected()
        val settings = machine.serverSettings
        settings.save(SettingsChange(archiveOnClose = true))
        settings.save(SettingsChange(archiveInactive = true, archiveIdleDays = 14))
        testScheduler.runCurrent()
        assertEquals("Update the server to change automatic archive.", settings.failure)
        assertTrue(fake.params("settings.update").isEmpty())
        settings.save(SettingsChange(archiveAfterMerge = "day"))
        testScheduler.runCurrent()
        assertEquals(setOf("archiveAfterMerge"), fake.params("settings.update").single().keys)
    }

    @Test
    fun anOlderConnectionGetsNeitherAutomaticUpdateChoice() = runTest {
        val (fake, machine) = connected()
        var refused: String? = null
        machine.serverSettings.save(SettingsChange(gitAutoPull = true))
        machine.projects.setAutoPull("p", null) { refused = it }
        testScheduler.runCurrent()
        assertEquals("Update the server to keep the default branch up to date.", refused)
        assertEquals(refused, machine.serverSettings.failure)
        assertTrue(fake.params("settings.update").isEmpty())
        assertTrue(fake.params("projects.setChoices").isEmpty())
    }

    @Test
    fun anOlderConnectionCannotReceiveAWorktreePreparationSetting() = runTest {
        val (fake, machine) = connected()
        machine.serverSettings.save(SettingsChange(prepareWorktrees = true))
        testScheduler.runCurrent()
        assertNotNull(machine.serverSettings.failure)
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun overlappingSavesStayBusyUntilTheLastEnds() = runTest {
        val (fake, machine) = connected()
        val first = fake.hold("settings.update")
        val second = fake.hold("settings.update")
        val writer = machine.serverSettings
        writer.save(SettingsChange(continueAfterLimit = true))
        writer.save(SettingsChange(snoozeUntilLimit = true))
        testScheduler.runCurrent()
        assertTrue(writer.saving)
        first.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(writer.saving)
        second.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(writer.saving)
    }
}
