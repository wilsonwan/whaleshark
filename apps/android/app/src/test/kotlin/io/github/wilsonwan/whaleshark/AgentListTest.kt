package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AgentListTest {
    @Test
    fun newUnknownAgentsTriggerOnlyOneExtraReadPerMachineInTenSeconds() = runTest {
        val one = FakeMachine(backgroundScope)
        val two = FakeMachine(backgroundScope)
        fun watch(fake: FakeMachine) =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        one.agents =
            JsonObject(one.agents + ("removed" to buildJsonObject { put("acp123", "Orchid") }))
        one.connect()
        two.connect()
        val first = watch(one)
        watch(two)
        testScheduler.runCurrent()
        assertEquals("Fake agent", first.agents.name("fake"))
        assertEquals("Orchid (removed)", first.agents.name("acp123"))
        assertEquals("other", first.agents.name("other"))
        suspend fun FakeMachine.arrive(id: String, expected: Int, agent: String = "other") {
            change(FakeMachine.session(id, agent = agent))
            testScheduler.runCurrent()
            assertEquals(expected, params("agents.list").size)
        }
        one.arrive("known", 1, "fake")
        one.arrive("new", 2)
        one.arrive("burst", 2)
        two.arrive("new", 2)
        delay(9999)
        one.arrive("early", 2)
        delay(1)
        one.arrive("early", 2)
        one.arrive("next", 3)
        first.selected.value = "s"
        testScheduler.runCurrent()
        assertEquals(4, one.params("agents.list").size)
        first.selected.value = null
        delay(20000)
        testScheduler.runCurrent()
        assertEquals(4, one.params("agents.list").size)
        one.drop()
        assertEquals("Fake agent", first.agents.name("fake"))
        one.connect()
        testScheduler.runCurrent()
        assertEquals(5, one.params("agents.list").size)
    }
}
