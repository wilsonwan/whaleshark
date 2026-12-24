package io.github.wilsonwan.whaleshark

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay

private val emptyDirectory = DirectorySnapshot(null, emptyMap())

@Composable
internal fun Machine.directory() =
    sessions?.link?.directory?.snapshot?.collectAsState()?.value ?: emptyDirectory

/** The directory, or the last list the phone kept while the server sent none. */
@Composable
internal fun Machine.shownDirectory(): DirectorySnapshot {
    val directory = directory()
    val last = sessions?.last?.snapshot?.collectAsState()?.value
    return if (directory.cursor == null && last != null) last else directory
}

@Composable internal fun Machine.state() = sessions?.link?.state?.collectAsState()?.value

/** Whether [state] is on its way to a connection that nothing kept from being up yet. */
internal fun loads(state: MachineState?) = state is MachineState.Connecting

@Composable
internal fun clock(period: Long): Long {
    val time by
        produceState(System.currentTimeMillis(), period) {
            while (true) {
                value = System.currentTimeMillis()
                delay(period)
            }
        }
    return time
}

@Composable
internal fun ConnectionStatus(state: MachineState?, stale: Boolean = false) {
    val status =
        state?.status(if (state is MachineState.Reconnecting) clock(1000) else 0)
            ?: Status("Needs you · local network permission", ColorTokens.statusApprBadgeFg)
    val words = status.words
    Text(
        if (stale) "Not up to date · $words" else words,
        color = LocalWhalesharkColors.current[status.color],
        style = MaterialTheme.typography.bodyMedium,
    )
    for (change in state?.warnings().orEmpty()) {
        Text(
            "Host key changed for ${change.address}\nStored: ${change.stored}\nOffered: ${change.offered}",
            color = MaterialTheme.colorScheme.error,
        )
    }
}

private val awakeProblems =
    mapOf(
        "unavailable" to "It does not let the server keep it awake.",
        "sign-in-screen" to
            "Its sign-in screen has its own power settings. While a person is signed in there, it stays awake.",
    )

internal fun awakeProblemText(problem: String) =
    listOfNotNull(
            "The computer may go to sleep while an agent works.",
            awakeProblems[problem],
        )
        .joinToString(" ")

/** What keeps a connection from being up to date, and what the person can do about it. */
internal data class Trouble(val text: String, val action: String, val connects: Boolean)

/** Null while the connection works, or is on its way for the first time. */
internal fun trouble(name: String, state: MachineState?): Trouble? {
    fun connect(text: String, action: String) = Trouble(text, action, connects = true)
    fun open(text: String, action: String) = Trouble(text, action, connects = false)
    return when (state) {
        null -> connect("$name needs access to your local network", "Allow")
        MachineState.Idle -> connect("$name is not connected", "Connect")
        is MachineState.Connecting -> null
        is MachineState.Connected ->
            if (state.warnings().isEmpty()) null else open("A host key of $name changed", "Review")
        is MachineState.Reconnecting -> connect("$name cannot be reached", "Try again")
        is MachineState.NeedsPerson ->
            when (state.reason) {
                is NeedsPersonReason.HostKeyUnknown ->
                    connect("$name has a host key to check", "Check")
                is NeedsPersonReason.HostKeyChanged ->
                    open("The host key of $name changed", "Review")
                NeedsPersonReason.SignInNeeded -> connect("$name asks you to sign in", "Sign in")
                NeedsPersonReason.AuthRejected ->
                    connect("$name did not accept the sign-in", "Sign in")
                NeedsPersonReason.KeyUnreadable -> open("This phone's key cannot be read", "Review")
            }
        is MachineState.NotInstalled ->
            if (state.reason == NotInstalledReason.Missing)
                open("Whaleshark is not installed on $name", "Set up")
            else open("The server on $name needs an update", "Update")
        is MachineState.Incompatible -> open("$name and this app need the same version", "Review")
        is MachineState.NotRunning -> connect("The server on $name is not running", "Try again")
        is MachineState.Failed -> connect("$name cannot be reached", "Try again")
    }
}
