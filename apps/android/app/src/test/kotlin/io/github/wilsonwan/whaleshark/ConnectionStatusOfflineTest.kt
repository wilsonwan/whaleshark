package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import org.junit.Assert.*
import org.junit.Test

class ConnectionStatusOfflineTest {
    @Test
    fun aConnectionOnItsWayIsNoFailure() {
        for (state in
            listOf(
                MachineState.Connecting(person = false),
                MachineState.Reconnecting(0, "The link closed"),
            )) assertEquals(
            Offline("Connecting to office…", Away.ON_ITS_WAY),
            offline("office", state),
        )
    }

    @Test
    fun onlyAFailedAttemptIsAFailure() {
        for (state in listOf(null, MachineState.Idle)) assertEquals(
            Offline("Not connected to office.", Away.OFF),
            offline("office", state),
        )
        for (state in
            listOf(
                MachineState.Failed("No route", 0),
                MachineState.NotRunning(0),
                MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded),
            )) assertEquals(
            Offline("Not connected to office.", Away.FAILED),
            offline("office", state),
        )
    }
}
