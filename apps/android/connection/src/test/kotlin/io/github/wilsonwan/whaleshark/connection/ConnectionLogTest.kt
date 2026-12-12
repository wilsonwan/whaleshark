package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectionLogTest {
    private val log = RecordingLog()
    private val address = Address("10.0.0.7", 22)

    private fun lineFor(name: String): String {
        log.note(
            "9.8.7",
            MachineEntry("machine-1", name, "me", listOf(address)),
            address,
            "connected",
        )
        return log.lines().last()
    }

    @Test
    fun aNameStaysOnItsLine() {
        assertEquals(
            "whaleshark-android 9.8.7 Work?bench?? 10.0.0.7:22: connected",
            lineFor("Work\nbench\r\u0007"),
        )
    }

    @Test
    fun aLongNameIsCutTo300Characters() {
        assertEquals(
            "whaleshark-android 9.8.7 ${"n".repeat(300)} 10.0.0.7:22: connected",
            lineFor("n".repeat(301)),
        )
    }
}
