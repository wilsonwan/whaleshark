package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.DeviceUse
import io.github.wilsonwan.whaleshark.protocol.EMULATORS_AT_ONCE
import io.github.wilsonwan.whaleshark.protocol.EmulatorFailure
import io.github.wilsonwan.whaleshark.protocol.EmulatorProblem
import io.github.wilsonwan.whaleshark.protocol.Emulators
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlin.math.roundToInt

private const val GIGABYTE = 1024.0 * 1024 * 1024
private const val UNLOCK_COMMAND = "sudo usermod -aG kvm \$USER"

/** Why the page of an emulator that is off shows no screen. */
@Composable
internal fun Device.away(
    name: String,
    book: DeviceBook,
    userOf: @Composable (DeviceUse) -> DeviceUser,
): String {
    val waiting = waiting(book, userOf)
    return when {
        waiting != null -> "$name waits $waiting."
        isStopping -> "$name is stopping."
        failure == EmulatorFailure.RUN -> "$name stopped by itself."
        failure == EmulatorFailure.START -> "$name did not start."
        else -> "$name does not run any more."
    }
}

/** What a person can do on the page of an emulator that is off. */
@Composable
internal fun StartOrCancel(
    book: DeviceBook,
    device: Device,
    session: String,
    connection: Connected?,
) {
    val emulators = book.list?.emulators ?: return
    if (device.state != DeviceState.OFF || device.isStopping) return
    val desk = book.emulators
    val enabled = book.isLive(connection) && !desk.isBusy(device.id)
    if (device.waitsFor != null)
        Action("Cancel", "stop-device", enabled = enabled) {
            desk.stop(device.id)
        }
    else if (emulators.problem == null)
        Action("Start again", "start-device", enabled = enabled, look = Look.FILLED) {
            desk.start(session, device.id)
        }
    Problem(desk, device.id)
}

@Composable
private fun Muted(text: String) =
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

/** Why [computer] cannot run emulators, and what helps. */
@Composable
internal fun EmulatorsProblem(problem: EmulatorProblem, computer: String) {
    val locked = problem == EmulatorProblem.KVM_CLOSED
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp)
            .testTag("emulators-problem"),
        Arrangement.spacedBy(8.dp),
    ) {
        Text(
            "$computer cannot run emulators" + if (locked) " yet" else "",
            style = MaterialTheme.typography.titleMedium,
        )
        when (problem) {
            EmulatorProblem.KVM_CLOSED -> {
                Muted(
                    "Linux keeps them locked for your user. Unlock them once with this command. It asks for your password. Then restart $computer."
                )
                Text(
                    UNLOCK_COMMAND,
                    Modifier.fillMaxWidth()
                        .clip(RoundedCornerShape(rowCorner))
                        .background(fillColor())
                        .padding(12.dp),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                )
                CopyButton("Copy command", "copy-unlock", UNLOCK_COMMAND)
            }
            EmulatorProblem.KVM_MISSING ->
                Muted(
                    "Its processor does not offer what they need. On a rented computer, the provider decides that. On your own, turn on virtualization in the settings that show before it starts."
                )
            EmulatorProblem.UNSUPPORTED -> Muted("There are none for this kind of computer.")
        }
    }
}

/** How many emulators may run at once. */
@Composable
internal fun EmulatorLimit(
    emulators: Emulators,
    computer: String,
    enabled: Boolean,
    set: (Int) -> Unit,
) {
    val counts = EMULATORS_AT_ONCE.toList()
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
        Arrangement.SpaceBetween,
        Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).widthIn(min = 160.dp).padding(end = 16.dp)) {
            Text("Emulators at once", style = MaterialTheme.typography.bodyLarge)
            Muted(
                "$computer has ${(emulators.memory / GIGABYTE).roundToInt()} GB of memory. Each one needs 4 to 5 GB." +
                    if (emulators.isSlow) " They are slow here, as there is no graphics card."
                    else ""
            )
        }
        Segments(
            counts.map { Segment("$it", "at-once-$it") },
            counts.indexOf(emulators.atOnce),
            Modifier.width(168.dp).semantics { contentDescription = "Emulators at once" },
            enabled,
        ) {
            if (counts[it] != emulators.atOnce) set(counts[it])
        }
    }
}
