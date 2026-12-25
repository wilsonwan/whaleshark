package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class ProofCallsTest {
    @Test
    fun theBytesOfAPartOfAVideoComeWithItsReply() = runTest {
        val machine = fake()
        machine.proofs.offer(mapOf("p1" to byteArrayOf(1, 2, 3, 4, 5)))
        val calls = testActions(machine).proofs
        val connection = machine.state.value as Connected
        val first = calls.video(connection, "s1", "p1", 0, 3) as Success
        assertArrayEquals(byteArrayOf(1, 2, 3), first.value)
        val rest = calls.video(connection, "s1", "p1", 3, 100) as Success
        assertArrayEquals(byteArrayOf(4, 5), rest.value)
        val gone = calls.video(connection, "s1", "p2", 0, 3) as Failure
        assertEquals("not_found", gone.code)
    }
}
