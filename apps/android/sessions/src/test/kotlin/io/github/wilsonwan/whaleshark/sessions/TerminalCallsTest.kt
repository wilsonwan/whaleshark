package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TerminalCallsTest {
    @Test
    fun callsGoToTheConnectionTheyWereMadeFor() = runTest {
        val machine = fake()
        machine.terminals.offer()
        val calls = testActions(machine).terminals
        val connection = machine.state.value as Connected
        val size = TerminalSize(40, 20)
        val made = (calls.create(connection, "s1", size) as Success).value
        assertEquals(size, made.size)
        assertEquals(listOf(made), (calls.list(connection, "s1") as Success).value)
        val transfer = calls.transfer()
        assertEquals(made, (calls.attach(connection, made.id, transfer) as Success).value.terminal)
        assertTrue(calls.type(connection, made.id, "ls\r") is Success)
        val wide = TerminalSize(90, 20)
        assertEquals(wide, (calls.resize(connection, made.id, wide) as Success).value.size)
        assertTrue(calls.detach(connection, transfer) is Success)
        assertTrue(calls.close(connection, made.id) is Success)
        assertEquals(emptyList<Any>(), (calls.list(connection, "s1") as Success).value)
        val earlier = connection.copy(connectionNumber = connection.connectionNumber - 1)
        val before = machine.calls("terminals.input").size
        assertTrue(calls.type(earlier, made.id, "ls\r") is SessionResult.Failure)
        assertEquals(before, machine.calls("terminals.input").size)
    }

    @Test
    fun aTransferIsNoneOfAnUpload() = runTest {
        val calls = testActions(fake()).terminals
        val first = calls.transfer()
        assertTrue(first > ProtocolLimits.MAX_UPLOAD_TRANSFER)
        assertTrue(calls.transfer() != first)
    }
}
