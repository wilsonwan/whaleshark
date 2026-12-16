package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

class ServerSettingsTest {
    @Test
    fun overlappingSavesStayBusyUntilTheLastEnds() = runTest {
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
