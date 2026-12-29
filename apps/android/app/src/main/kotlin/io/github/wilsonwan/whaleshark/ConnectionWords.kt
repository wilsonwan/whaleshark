package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason

/**
 * Why the app cannot use a computer, as a person needs to know it. The desktop app says the same,
 * and `words-cases.json` there holds both to it.
 */
internal enum class ConnectionRefusal(
    /** Under or beside the name of the computer. */
    val short: String,
    /** A sentence without its full stop, about the computer with this name. */
    val about: (name: String) -> String,
    /** What mends it, on the page of the computer. */
    val button: String,
    /** Whether that button connects. Else it opens what the person has to see first. */
    val connects: Boolean = true,
    /** Whether it went wrong without anything the person could have done. */
    val failed: Boolean = false,
) {
    LOCAL_NETWORK(
        "Needs access to your local network",
        { "$it needs access to your local network" },
        "Allow",
    ),
    OFF("Not connected", { "$it is not connected" }, "Connect"),
    UNREACHABLE("Cannot be reached", { "$it cannot be reached" }, "Try again", failed = true),
    OFFLINE("Offline", { "$it is offline" }, "Try again"),
    STOPPED(
        "The server is not running",
        { "The server on $it is not running" },
        "Try again",
        failed = true,
    ),
    SIGN_IN("Needs you to sign in", { "$it needs you to sign in" }, "Sign in"),
    SIGN_IN_REFUSED(
        "Did not accept the sign-in",
        { "$it did not accept the sign-in" },
        "Sign in",
    ),
    NOT_LET_IN(
        "Does not know this phone yet",
        { "$it does not know this phone yet" },
        "Try again",
    ),
    PAIRING_ENDED(
        "Pairing ended",
        { "Access to $it through this pairing has ended" },
        "Try again",
    ),
    PHONE_KEY_UNREADABLE(
        "This phone's key cannot be read",
        { "This phone's key cannot be read" },
        "Open Phone key",
        connects = false,
    ),
    HOST_KEY_UNKNOWN("Has a host key to check", { "$it has a host key to check" }, "Check"),
    HOST_KEY_CHANGED(
        "The host key changed",
        { "The host key of $it changed" },
        "Review",
        connects = false,
    ),
    NOT_INSTALLED(
        "Whaleshark is not installed",
        { "Whaleshark is not installed on $it" },
        "Set up",
        connects = false,
    ),
    SERVER_OLD(
        "The server needs an update",
        { "The server on $it needs an update" },
        "Update",
        connects = false,
    ),
    APP_OLD(
        "This app needs an update",
        { "This app is too old for the server on $it" },
        "Update",
        connects = false,
    );

    fun sentence(name: String) = about(name) + "."
}

private const val APP_PROTOCOL = 1

/** Nothing is wrong: the computer is not in use now. */
internal val ConnectionRefusal.isQuiet
    get() = this == ConnectionRefusal.OFF || this == ConnectionRefusal.OFFLINE

internal fun refusal(reason: NeedsPersonReason) =
    when (reason) {
        is NeedsPersonReason.HostKeyUnknown -> ConnectionRefusal.HOST_KEY_UNKNOWN
        is NeedsPersonReason.HostKeyChanged -> ConnectionRefusal.HOST_KEY_CHANGED
        NeedsPersonReason.SignInNeeded -> ConnectionRefusal.SIGN_IN
        NeedsPersonReason.AuthRejected -> ConnectionRefusal.SIGN_IN_REFUSED
        NeedsPersonReason.KeyNotKnown -> ConnectionRefusal.NOT_LET_IN
        NeedsPersonReason.KeyUnreadable -> ConnectionRefusal.PHONE_KEY_UNREADABLE
    }

/** Null while the connection works, or is on its way for the first time. */
internal fun MachineState?.refusal(): ConnectionRefusal? =
    when (this) {
        null -> ConnectionRefusal.LOCAL_NETWORK
        MachineState.Idle -> ConnectionRefusal.OFF
        is MachineState.Connecting,
        is MachineState.Connected -> null
        is MachineState.Reconnecting,
        is MachineState.Failed -> ConnectionRefusal.UNREACHABLE
        is MachineState.Offline -> ConnectionRefusal.OFFLINE
        is MachineState.NeedsPerson ->
            if (pairingEnded) ConnectionRefusal.PAIRING_ENDED else refusal(reason)
        is MachineState.NotInstalled ->
            if (reason == NotInstalledReason.Missing) ConnectionRefusal.NOT_INSTALLED
            else ConnectionRefusal.SERVER_OLD
        is MachineState.NotRunning -> ConnectionRefusal.STOPPED
        is MachineState.Incompatible ->
            if (protocol < APP_PROTOCOL) ConnectionRefusal.SERVER_OLD else ConnectionRefusal.APP_OLD
    }

/** What the connection said went wrong, where that tells more than the sentence. */
internal fun MachineState?.detail(): String? =
    when (this) {
        is MachineState.Reconnecting -> lastFailure
        is MachineState.Failed -> message
        else -> null
    }
