package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BuildCallsTest {
    @Test
    fun theBytesOfAPartComeWithItsReply() = runTest {
        val machine = fake()
        machine.builds.offer(mapOf("b1" to byteArrayOf(1, 2, 3, 4, 5)))
        val calls = testActions(machine).builds
        val connection = machine.state.value as Connected
        val first = calls.read(connection, "b1", 0, 3) as Success
        assertArrayEquals(byteArrayOf(1, 2, 3), first.value)
        val rest = calls.read(connection, "b1", 3, 100) as Success
        assertArrayEquals(byteArrayOf(4, 5), rest.value)
        val gone = calls.read(connection, "b2", 0, 3) as Failure
        assertEquals("not_found", gone.code)
        machine.builds.silent = true
        val lost = calls.read(connection, "b1", 0, 3) as Failure
        assertTrue(lost.replyLost)
    }

    @Test
    fun aBuildOpensOnTheDeviceThatTheServerOrThePersonChose() = runTest {
        val machine = fake()
        machine.builds.offer(emptyMap())
        val calls = testActions(machine).builds
        val connection = machine.state.value as Connected
        assertEquals(Success("emulator-5554"), calls.open(connection, "b1", null))
        assertEquals(Success("phone-1"), calls.open(connection, "b1", "phone-1"))
        assertEquals(listOf("b1" to null, "b1" to "phone-1"), machine.builds.opened)
    }
}
