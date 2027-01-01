package io.github.wilsonwan.whaleshark

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState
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
    val confirmed = if (directory.cursor == null && last != null) last else directory
    return sessions?.listChanges?.shown(confirmed) ?: confirmed
}

@Composable internal fun Machine.state() = sessions?.link?.state?.collectAsState()?.value

/** Whether [state] is on its way to a connection that nothing kept from being up yet. */
internal fun loads(state: MachineState?) = state is MachineState.Connecting

internal enum class Away {
    ON_ITS_WAY,
    OFF,
    FAILED,
}

/** Why a page cannot reach its computer. */
internal data class Offline(val text: String, val away: Away) {
    val color
        @Composable
        get() =
            if (away == Away.FAILED) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant
}

/** Null while the connection works. */
internal fun offline(name: String, state: MachineState?): Offline? =
    when (state) {
        is MachineState.Connected -> null
        is MachineState.Connecting,
        is MachineState.Reconnecting -> Offline("Connecting to $name…", Away.ON_ITS_WAY)
        null,
        MachineState.Idle -> Offline("Not connected to $name.", Away.OFF)
        is MachineState.Offline -> Offline("$name is offline.", Away.OFF)
        else -> Offline("Not connected to $name.", Away.FAILED)
    }

@Composable
internal fun OfflineLine(offline: Offline) = MessageLine(offline.text, color = offline.color)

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
        state?.status()
            ?: Status(ConnectionRefusal.LOCAL_NETWORK.short, ColorTokens.statusApprBadgeFg)
    val words = status.words
    Text(
        if (stale) "Not up to date · $words" else words,
        color = LocalWhalesharkColors.current[status.color],
        style = MaterialTheme.typography.bodyMedium,
    )
    state.detail()?.let {
        Text(
            it,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    ChangedHostKeys(state)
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
    if (state is MachineState.Connected && state.warnings().isNotEmpty())
        return Trouble("A host key of $name changed", "Review", connects = false)
    val refusal = state.refusal() ?: return null
    return if (refusal == ConnectionRefusal.NOT_LET_IN)
        Trouble(refusal.about(name), "Let it in", connects = false)
    else Trouble(refusal.about(name), refusal.button, refusal.connects)
}
