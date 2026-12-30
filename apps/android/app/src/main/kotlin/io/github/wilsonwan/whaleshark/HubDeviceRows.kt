package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubMember
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal const val LET_ALL = "Let in on all computers"
private const val REMOVE_ALL = "Remove everywhere"

internal fun Phones.Lists.waiting(list: Hub.DeviceList): List<HubDevice> {
    val approved = list.devices.map { it.key }.toSet()
    return buildList<HubDevice> {
            for (one in listed) one.key?.let {
                add(HubDevice(it, AccessOpening.deviceName(one.name), one.device ?: "phone"))
            }
            for (one in byHand) one.key?.let {
                add(HubDevice(it, AccessOpening.deviceName(one.name), one.device ?: "phone"))
            }
        }
        .distinctBy { it.key }
        .filter { it.key !in approved }
}

internal fun approvalWords(name: String, computers: List<String>) =
    "Let $name in on ${namesText(computers)}?\n\nIt will also get in on computers you switch on later."

private fun removalWords(device: HubDevice, own: String?, computers: List<String>) =
    "Remove ${device.label(own)} from ${namesText(computers)}?\n\nThis ends its access even where you let it in separately." +
        if (device.key == own) " This app will lose its connections." else ""

@Composable
internal fun HubDeviceRows(
    desk: HubDevices,
    machine: Machine,
    picture: HubPicture,
    switches: DeviceSwitches,
) {
    desk.readingProblem?.let { HubProblem(it) }
    val status = desk.status ?: return
    val list = status.list ?: return
    val names = status.reached(machine.name, picture)
    val waiting = phoneLists(machine)?.waiting(list).orEmpty()
    val approved = list.devices.map { HubDevice(it.key, it.name, it.device) }
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf<Pair<HubDevice, Boolean>?>(null) }
    var busy by remember { mutableStateOf(false) }
    Group("Devices of the hub")
    desk.problem?.let { HubProblem(it) }
    status.problem?.let { HubProblem(it) }
    for (line in status.progress(picture)) HubWords(line, "hub-device-progress")
    if (approved.isEmpty() && waiting.isEmpty()) HubWords("No devices yet.")
    for (device in waiting + approved) key(device.key) {
        val remove = device in approved
        NavRow(
            device.label(desk.own),
            "hub-device-${device.key}",
            detail = if (remove) REMOVE_ALL else LET_ALL,
            titleLines = Int.MAX_VALUE,
            detailLines = Int.MAX_VALUE,
            enabled = !busy,
        ) {
            selected = device to remove
        }
    }
    selected?.let { (device, remove) ->
        if (device in (if (remove) approved else waiting))
            Confirm(
                if (remove) removalWords(device, desk.own, names)
                else approvalWords(device.label(desk.own), names),
                if (remove) "Remove" else "Let in",
                { selected = null },
            ) {
                selected = null
                busy = true
                scope.launch {
                    if (remove) desk.remove(device) else desk.problem = desk.approve(device)
                    busy = false
                }
            }
        else LaunchedEffect(device) { selected = null }
    }
    for (member in picture.states[desk.hub]?.members.orEmpty()) key(member.computer) {
        DeviceSwitch(desk.hub, member, picture, switches)
    }
    var more by remember { mutableStateOf(false) }
    Box(Modifier.padding(horizontal = 20.dp)) {
        DetailsToggle("How this works", "hub-device-help", more) { more = !more }
    }
    if (more)
        HubWords(
            "Only switch this on where you trust the hub. An approved device can let others in too. Each computer starts with it off. An offline computer catches up when it next reaches the hub. Keys you added by hand stay."
        )
}

@Composable
private fun DeviceSwitch(
    hub: String,
    member: HubMember,
    picture: HubPicture,
    switches: DeviceSwitches,
) {
    val scope = rememberCoroutineScope()
    val id = member.computer
    val connection = picture.withDevices[id] ?: return
    if (picture.states[id]?.hub != hub) return
    var state by remember(connection) { mutableStateOf<Hub.Devices?>(null) }
    LaunchedEffect(connection, switches.busy, switches.revision) {
        while (!switches.busy) {
            val result = switches.owner.computers.deviceCall(id, connection, Hub.devices())
            state = (result as? SessionResult.Success)?.value
            delay(3.seconds)
        }
    }
    val local = state ?: return
    SwitchRow(
        "Let in the devices of the hub",
        "hub-devices-$id",
        local.enabledFor == hub,
        "Whoever controls the hub can let a device in on ${member.name}.",
        enabled = !switches.busy,
    ) { on ->
        scope.launch { switches.change(hub, listOf(id), on) {} }
    }
    local.problem?.let { HubProblem(it) }
}

internal class DeviceSwitches(val owner: HubOwner) {
    var busy by mutableStateOf(false)
        private set

    var revision by mutableIntStateOf(0)
        private set

    var preview by mutableStateOf<Preview?>(null)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    class Preview(val name: String, val affected: List<Hub.Affected>, val own: String?) {
        val answer = CompletableDeferred<List<String>?>()
    }

    private class Choice(affected: List<Hub.Affected>, val keep: List<String>) {
        val reviewed = affected.map { it.key }.toSet()
    }

    private suspend fun review(id: String, affected: List<Hub.Affected>): List<String>? {
        if (affected.isEmpty()) return emptyList()
        val question = Preview(owner.nameOf(id) ?: id, affected, owner.ownKey())
        preview = question
        val answer = question.answer.await()
        preview = null
        return answer
    }

    suspend fun change(hub: String?, ids: List<String>, on: Boolean, then: suspend () -> Unit) {
        if (busy) return
        busy = true
        problem = null
        try {
            val picture = owner.computers.picture.value
            if (hub != null && (!on || hub in picture.withDevices)) {
                val targets = ids.filter {
                    it in picture.withDevices && picture.states[it]?.hub == hub
                }
                suspend fun <T> call(id: String, request: SessionCall<T>): T? {
                    val connection = picture.withDevices.getValue(id)
                    return when (val result = owner.computers.deviceCall(id, connection, request)) {
                        is SessionResult.Success -> result.value
                        is SessionResult.Failure -> {
                            problem = result.message
                            null
                        }
                    }
                }

                val choices = mutableMapOf<String, Choice>()
                if (!on && targets.size > 1)
                    for (id in targets) {
                        val affected = call(id, Hub.devices())?.affected ?: return
                        choices[id] = Choice(affected, review(id, affected) ?: return)
                    }
                for (id in targets) {
                    val choice = choices[id]
                    var keep: List<String>? = null
                    while (true) {
                        val reply = call(id, Hub.switchDevices(hub, on, keep)) ?: return
                        if (reply.done) break
                        if (choice == null) {
                            keep = review(id, reply.affected) ?: return
                        } else if (
                            keep != null || reply.affected.any { it.key !in choice.reviewed }
                        ) {
                            problem = "The devices changed. Try again."
                            return
                        } else keep = choice.keep
                    }
                }
            }
            then()
        } finally {
            preview = null
            busy = false
            revision++
        }
    }
}

@Composable
internal fun KeepDevices(preview: DeviceSwitches.Preview) {
    val own = preview.own
    var keep by remember(preview) { mutableStateOf(setOfNotNull(own)) }
    val cancel: () -> Unit = { preview.answer.complete(null) }
    AlertDialog(
        onDismissRequest = cancel,
        title = { Text("Keep access on ${preview.name}?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("Choose which devices can still get in here.")
                for (one in preview.affected) {
                    val self = one.key == own
                    SwitchRow(
                        if (self) "${one.name} (this phone)" else one.name,
                        "hub-keep-${one.key}",
                        one.key in keep,
                        if (self && one.key !in keep) "This app will lose this connection."
                        else if (one.connected) "Connected" else null,
                        side = 0.dp,
                    ) {
                        keep = if (it) keep + one.key else keep - one.key
                    }
                }
            }
        },
        confirmButton = {
            Action("Continue", "confirm", look = Look.FILLED) {
                preview.answer.complete(preview.affected.map { it.key }.filter { it in keep })
            }
        },
        dismissButton = { Action("Cancel", "cancel", onClick = cancel) },
    )
}
