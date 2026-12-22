package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HomeRefreshTest {
    private fun TestScope.machine(fake: FakeMachine): Machine {
        val project = MutableStateFlow<String?>(null)
        return Machine(
            MachineEntry("m", "office", "sam", listOf(Address("work.example", 22))),
            "office",
            null,
            project,
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
            ),
            null,
            null,
        )
    }

    private fun FakeMachine.reads() = calls.count { it.method == "directory.subscribe" }

    @Test
    fun readsTheListAgainWhenConnected() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val refresh = HomeRefresh(this)
        val machines = listOf(machine(fake))
        val before = fake.reads()
        val held = fake.hold("directory.subscribe")
        refresh.start(machines) { fail("It is connected") }
        testScheduler.runCurrent()
        assertTrue(refresh.going)
        refresh.start(machines) { fail("It is connected") }
        held.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(refresh.going)
        assertEquals(before + 1, fake.reads())
        fake.failNext("directory.subscribe", "internal", "No")
        refresh.start(machines) { fail("It is connected") }
        testScheduler.runCurrent()
        assertFalse(refresh.going)
        assertEquals(before + 2, fake.reads())
    }

    @Test
    fun reconnectsAndEndsWhenThatIsDoneOrHasFailed() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.disconnect(MachineState.Idle)
        val refresh = HomeRefresh(this)
        val machines = listOf(machine(fake))
        val asked = mutableListOf<String>()
        fun start(then: suspend () -> Unit) =
            refresh.start(machines) {
                asked += it.name
                fake.disconnect(MachineState.Connecting(true))
                launch { then() }
            }
        start { fake.disconnect(MachineState.Failed("No route", 1)) }
        testScheduler.runCurrent()
        assertFalse(refresh.going)
        start { fake.connect() }
        testScheduler.runCurrent()
        assertFalse(refresh.going)
        assertEquals(listOf("office", "office"), asked)
        fake.drop()
        start {}
        testScheduler.advanceTimeBy(29_000)
        assertTrue(refresh.going)
        testScheduler.advanceTimeBy(2_000)
        assertFalse(refresh.going)
    }
}
