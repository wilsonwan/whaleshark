package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIBRARY
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MISSION_RESTART
import io.github.wilsonwan.whaleshark.protocol.SESSIONS_GO_ON

/** Each time is in milliseconds since the epoch. */
sealed interface MachineState {
    data object Idle : MachineState

    /**
     * [person] is true when the person started the attempt. [starting] is true while a server that
     * was just installed or replaced does not answer yet; it lasts across the attempts.
     */
    data class Connecting(val person: Boolean, val starting: Boolean = false) : MachineState

    /**
     * The server accepted the hello and the directory is subscribed. [features] are those both
     * sides announced. [changedHostKeys] are the addresses this attempt refused before it reached
     * the one it uses. [throughHub] is true when none of them answered and the hub leads there.
     */
    data class Connected(
        val app: AppInfo,
        val features: List<String>,
        val changedHostKeys: List<NeedsPersonReason.HostKeyChanged>,
        val connectionNumber: Long = 0,
        val throughHub: Boolean = false,
        /** How far the clock of the server is ahead of the phone's, in milliseconds. */
        val clockAhead: Long = 0,
        /** Whether the server announced [MISSION_LOOKS], which the phone does not have to. */
        val missionLooks: Boolean = false,
        /** Whether the server announced [MISSION_LIBRARY], which the phone does not have to. */
        val missionLibrary: Boolean = false,
        /** Whether the server announced [MISSION_RESTART]. */
        val missionRestart: Boolean = false,
    ) : MachineState

    data class Reconnecting(val nextAttemptAt: Long, val lastFailure: String) : MachineState

    /**
     * Waits for [MachineConnection.connect] or a new grant of access through
     * [MachineConnection.admitted].
     */
    data class NeedsPerson(val reason: NeedsPersonReason, val pairingEnded: Boolean = false) :
        MachineState

    data class NotInstalled(val reason: NotInstalledReason, val nextCheckAt: Long) : MachineState

    data class NotRunning(val nextAttemptAt: Long) : MachineState

    /**
     * The server speaks the major version [protocol], which this app does not. Only a person
     * attempt or [MachineConnection.retryAfterChange] for this attempt ends this state.
     */
    data class Incompatible(val server: AppInfo, val protocol: Long) : MachineState

    /** [message] is at most [MAX_MESSAGE_LENGTH] characters. */
    data class Failed(
        val message: String,
        val nextAttemptAt: Long,
        val programExited: Boolean = false,
    ) : MachineState

    /**
     * Nothing answered several times, so the computer is most likely off. No attempt follows until
     * the person asks, the app comes to the foreground, the network changes or the hub leads there.
     */
    data class Offline(val message: String) : MachineState
}

/** Whether every session there goes on by itself after an update of the server. */
val MachineState?.sessionsGoOn
    get() = this is MachineState.Connected && SESSIONS_GO_ON in features
