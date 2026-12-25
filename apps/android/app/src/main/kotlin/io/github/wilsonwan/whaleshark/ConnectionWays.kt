package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.Way
import io.github.wilsonwan.whaleshark.connection.WayKind
import io.github.wilsonwan.whaleshark.connection.wayKind

internal fun givenWays(entry: MachineEntry) = entry.addresses.map { Way(it, wayKind(it.host)) }

/** The addresses of [entry], then those of [known] that its server told. */
internal fun waysTo(entry: MachineEntry, known: List<Way>?) =
    givenWays(entry) + known.orEmpty().filter { it.isLearned }

@Composable internal fun Machine.ways() = waysTo(entry, connection?.ways?.collectAsState()?.value)

internal val WayKind.words
    get() =
        when (this) {
            WayKind.Local -> "Local network"
            WayKind.Tailscale -> "Tailscale"
        }

/** What a connection page shows of the ways to a computer. */
@Composable
internal fun ConnectionWays(
    user: String,
    ways: List<Way>,
    state: MachineState?,
    usedAddress: Address?,
) {
    val throughHub = (state as? MachineState.Connected)?.throughHub == true
    if (ways.size == 1 && !throughHub) return WayText("$user@${ways.single().address}")
    for (way in ways) {
        val isUsed = state is MachineState.Connected && !throughHub && way.address == usedAddress
        WayRow(way.kind?.words, "$user@${way.address}", isUsed)
    }
    if (throughHub) WayRow(null, "Hub", isUsed = true)
}

@Composable
private fun WayRow(name: String?, text: String, isUsed: Boolean) {
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.testTag("way"),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            WayText(text)
            if (name != null)
                Text(
                    name,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
        }
        if (isUsed) WayText("In use")
    }
}

@Composable
private fun WayText(text: String) =
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
