package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

private const val SIGN_OUT = "Sign out other devices"
private const val UPDATE = "Update the server to sign out other devices."

private data class PhoneReading(val list: Phones.Lists? = null, val problem: String? = null)

@Composable
internal fun phoneLists(machine: Machine) =
    readDevices(machine, machine.state() as? MachineState.Connected, 0).list

@Composable
private fun readDevices(
    machine: Machine,
    connected: MachineState.Connected?,
    refresh: Int,
): PhoneReading {
    val sessions = machine.sessions ?: return PhoneReading()
    if (connected == null || Phones.FEATURE !in connected.features) return PhoneReading()
    var reading by remember(sessions, connected) { mutableStateOf(PhoneReading()) }
    LaunchedEffect(sessions, connected, refresh) {
        var changed = false
        launch(start = CoroutineStart.UNDISPATCHED) {
            sessions.link.events.collect { event ->
                if (event.name == "phones.changed") {
                    changed = true
                    reading =
                        runCatching { PhoneReading(Phones.readChanged(event)) }
                            .getOrElse {
                                PhoneReading(problem = "The device list could not be read.")
                            }
                }
            }
        }
        val reply = sessions.actions.phones(connected)
        if (!changed)
            reading =
                when (reply) {
                    is SessionResult.Success -> PhoneReading(reply.value)
                    is SessionResult.Failure -> PhoneReading(problem = reply.message)
                }
    }
    return reading
}

private class PairingChangeRequest(val pairing: Phones.Listed? = null, val manual: Boolean = false)

private class PairingReport(val text: String, val retry: PairingChangeRequest? = null)

private fun outcome(
    name: String,
    change: PairingChangeRequest,
    result: SessionResult<Phones.Revocation>,
): PairingReport {
    val value =
        when (result) {
            is SessionResult.Failure ->
                return PairingReport("$name · Access may remain. ${result.message}", change)
            is SessionResult.Success -> result.value
        }
    val text = buildList {
        when (value) {
            is Phones.SignedOut -> {
                add(
                    if (value.removed == 1L) "Removed 1 pairing."
                    else "Removed ${value.removed} pairings."
                )
                add("Pairing codes expired.")
                if (value.keptByHub > 0) {
                    val count =
                        if (value.keptByHub == 1L) "1 device" else "${value.keptByHub} devices"
                    add(
                        "The hub still grants access to $count. Use Remove everywhere in Devices of the hub."
                    )
                }
                if (value.keyElsewhere) add("A removed key also has access by hand.")
            }
            is Phones.Removed -> {
                add("Removed the pairing for ${checkNotNull(change.pairing).name.oneLine()}.")
                if (value.keyElsewhere) add("The key also has access by hand.")
            }
        }
        if (change.manual && !value.keyElsewhere) add("Access added by hand remains.")
        if (change.manual || value.keyElsewhere)
            add("Manage access added by hand separately in ~/.ssh/authorized_keys.")
    }
    return PairingReport("$name · ${text.joinToString(" ")}")
}

private class OwnPhoneKey(val key: String?)

private fun Phones.Device.protectedHere(list: Phones.Lists, own: OwnPhoneKey?): Boolean {
    if (current || byHub) return true
    if (list.knowsCurrent) return false
    if (own == null && pairings.any { it.key != null }) return true
    return pairings.any {
        if (it.key != null && own?.key != null) it.key == own.key
        else it.connected && it.device != "computer"
    }
}

@Composable
internal fun ConnectedPhones(machine: Machine, keys: PhoneKeys) {
    val name = machine.name.oneLine()
    val connected = machine.state() as? MachineState.Connected
    val scope = rememberCoroutineScope()
    var refresh by remember(machine.entry.id) { mutableIntStateOf(0) }
    var asking by remember(machine.entry.id) { mutableStateOf<PairingChangeRequest?>(null) }
    var busy by remember(machine.entry.id) { mutableStateOf(false) }
    var report by remember(machine.entry.id) { mutableStateOf<PairingReport?>(null) }
    val reading = readDevices(machine, connected, refresh)
    val lists = reading.list
    var ownKey by remember(keys, connected) { mutableStateOf<OwnPhoneKey?>(null) }
    LaunchedEffect(keys, connected, lists?.knowsCurrent) {
        if (lists?.knowsCurrent == false) ownKey = OwnPhoneKey(keys.ownPublicKey())
    }
    val supports = connected != null && Phones.SIGN_OUT in connected.features
    fun send(change: PairingChangeRequest) {
        if (busy) return
        asking = null
        val actions = machine.sessions?.actions
        if (connected == null || actions == null) {
            report = PairingReport("$name is offline. Connect to it first.", change)
            return
        }
        busy = true
        report = null
        scope.launch {
            val pairing = change.pairing
            val result: SessionResult<Phones.Revocation> =
                when {
                    pairing == null -> actions.signOutOthers(connected)
                    lists == null ||
                        lists.devices.any { device ->
                            device.pairings.any { it.id == pairing.id } &&
                                device.protectedHere(lists, ownKey)
                        } -> SessionResult.Failure("Check this pairing again before removing it.")
                    else -> actions.removePhone(connected, checkNotNull(pairing.id))
                }
            report = outcome(name, change, result)
            if (result is SessionResult.Success) refresh++
            busy = false
        }
    }
    PhoneSummary(lists?.connected.orEmpty())
    Text(
        "Devices on $name",
        Modifier.testTag("paired-devices"),
        style = MaterialTheme.typography.titleMedium,
    )
    when {
        connected == null -> DeviceNote("Cannot reach $name. Connect to see its devices.")
        Phones.FEATURE !in connected.features -> DeviceNote("Update the server to see its devices.")
        reading.problem != null -> {
            MessageLine(reading.problem)
            Action("Reload list", "devices-reload") { refresh++ }
        }
        lists == null -> DeviceNote("Reading devices…")
        lists.devices.isEmpty() -> DeviceNote("No pairings on $name.")
        else -> {
            val now = clock(60_000) + connected.clockAhead
            for ((index, device) in lists.devices.withIndex()) {
                val id = device.pairings.firstOrNull()?.id ?: "hand-${device.byHand?.id ?: index}"
                key(id, index) {
                    DeviceRow(device, id, name, now, busy, device.protectedHere(lists, ownKey)) {
                        asking = PairingChangeRequest(it, device.byHand != null)
                    }
                }
            }
        }
    }
    if (connected != null && !supports) DeviceNote(UPDATE)
    Action(
        "$SIGN_OUT on $name",
        "sign-out-others",
        enabled = supports && !busy,
        look = Look.DANGER,
    ) {
        asking = PairingChangeRequest(manual = !lists?.byHand.isNullOrEmpty())
    }
    if (busy) DeviceNote("Updating access on $name…")
    report?.let { shown ->
        val position = remember { BringIntoViewRequester() }
        LaunchedEffect(shown) {
            withFrameNanos {}
            position.bringIntoView()
        }
        Column(Modifier.bringIntoViewRequester(position), Arrangement.spacedBy(6.dp)) {
            Text(
                shown.text,
                Modifier.testTag("devices-result").semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodyMedium,
            )
            shown.retry?.let { change ->
                Action(
                    "Try again",
                    "devices-retry",
                    enabled =
                        !busy &&
                            connected != null &&
                            (if (change.pairing == null) supports else lists != null),
                    look = Look.DANGER,
                ) {
                    send(change)
                }
            }
        }
    }
    asking?.let { change ->
        val pairing = change.pairing
        val message =
            if (pairing == null)
                "$SIGN_OUT on $name?\n\nThis connection stays open. Other directly paired devices will disconnect and need to pair again. Outstanding pairing codes will stop working.\n\nAccess added by hand or granted through a hub may remain."
            else
                "Remove ${pairing.name.oneLine()} from $name?\n\nThis ends connections using that pairing on $name. Other ways to connect may remain."
        Confirm(
            message,
            if (pairing == null) SIGN_OUT else "Remove",
            { asking = null },
            null,
            Look.DANGER,
        ) {
            send(change)
        }
    }
}

@Composable
private fun DeviceNote(text: String) {
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
private fun DeviceRow(
    device: Phones.Device,
    id: String,
    name: String,
    now: Long,
    busy: Boolean,
    protectedHere: Boolean,
    remove: (Phones.Listed) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val last =
        if (device.connected) "Now"
        else
            device.lastConnectedAt
                ?.let { since(it, now) }
                ?.let { if (it == "now") "just now" else it } ?: "Never connected"
    val label = device.name.oneLine() + if (device.current) " · This device" else ""
    Column(Modifier.fillMaxWidth()) {
        DetailsToggle(label, "paired-$id", open, "$label, $last") { open = !open }
        Row(
            Modifier.padding(start = 22.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (device.connected)
                Box(
                    Modifier.size(8.dp)
                        .background(
                            LocalWhalesharkColors.current[ColorTokens.statusDone],
                            CircleShape,
                        )
                )
            Text(last, Modifier.testTag("last-$id"), style = MaterialTheme.typography.bodyMedium)
            if (device.computer) DeviceNote("· Computer")
            if (device.pairings.isEmpty()) DeviceNote("· Added by hand")
        }
        if (open)
            Column(Modifier.padding(start = 22.dp), Arrangement.spacedBy(4.dp)) {
                for (pairing in device.pairings) {
                    DeviceNote("$name · ${pairing.name.oneLine()}")
                    pairing.addedAt?.let { DeviceNote("Added ${since(it, now)}") }
                    if (!protectedHere && pairing.id != null) {
                        Action(
                            "Remove",
                            "remove-pairing-${pairing.id}",
                            enabled = !busy,
                            look = Look.DANGER,
                        ) {
                            remove(pairing)
                        }
                    }
                }
                if (device.byHub)
                    DeviceNote(
                        "The hub grants access. Use Remove everywhere in Devices of the hub."
                    )
                device.byHand?.let {
                    DeviceNote(
                        "${it.name.oneLine()} was added by hand. Manage this access separately in ~/.ssh/authorized_keys on $name."
                    )
                }
            }
    }
}

@Composable
private fun PhoneSummary(names: List<String>) {
    if (names.isEmpty()) return
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.semantics(mergeDescendants = true) {}.testTag("connected-phones"),
        Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            LineIcons.smartphone,
            contentDescription = "Phones connected now",
            Modifier.padding(top = 2.dp).size(16.dp),
            tint = muted,
        )
        Text(
            names.joinToString(", ") { it.oneLine() },
            color = muted,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
