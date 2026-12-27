package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.protocol.HubReachHere
import io.github.wilsonwan.whaleshark.protocol.HubState
import io.github.wilsonwan.whaleshark.protocol.NamedComputer

/** Whether devices reach a computer through the hub. */
internal data class ReachedPlace(
    val computer: NamedComputer,
    val text: String,
    /** Null where a person can change nothing about it here. */
    val on: Boolean? = null,
)

internal fun reachedPlaces(
    hub: String,
    known: List<NamedComputer>,
    picture: HubPicture,
    leftOut: Set<String>,
    now: Long,
): List<ReachedPlace> =
    hubNames(hub, known, picture.states[hub]).map {
        reached(it, picture.states[hub], picture, it.computer in leftOut, now)
    }

private fun reached(
    computer: NamedComputer,
    hub: HubState?,
    picture: HubPicture,
    out: Boolean,
    now: Long,
): ReachedPlace {
    val id = computer.computer
    val state = picture.states[id]
    val member = hub?.members?.find { it.computer == id }
    val here = state?.reachHere
    fun says(text: String) = ReachedPlace(computer, text, on = true)
    return when {
        id in picture.old || state != null && id !in picture.withReach ->
            ReachedPlace(computer, "Update its server to reach it through the hub")
        out -> ReachedPlace(computer, "Left out", on = false)
        here?.state == HubReachHere.NO_SSH ->
            ReachedPlace(computer, "It has no SSH server, so it cannot be reached like this")
        id in hub?.reach?.computers.orEmpty() -> says("Can be reached through the hub")
        hub?.members == null -> says("Checking")
        member == null -> says(JOIN)
        state == null -> says(member.lastHeard(now))
        here == null || !here.on || here.state in listOf(HubReachHere.NEW, HubReachHere.OPEN) ->
            says("Connecting…")
        else -> says(here.message ?: "The hub cannot lead to it now")
    }
}

private fun MachineState?.isThroughHub() = this is MachineState.Connected && throughHub

/** The names of the computers that this phone is connected to through the hub now. */
@Composable
internal fun throughHub(machines: List<Machine>, computer: String? = null): List<String> =
    machines
        .filter { machine ->
            val led = key(machine.entry.id) { machine.state().isThroughHub() }
            led && (computer == null || machine.serverId == computer)
        }
        .map { it.name }

/** What ending the way to the computers [names] does, or null when nothing uses it. */
internal fun endsWay(names: List<String>, again: String = "switch it on again"): String? {
    if (names.isEmpty()) return null
    val all =
        if (names.size == 1) names.single()
        else "${names.dropLast(1).joinToString()} and ${names.last()}"
    val ended = if (names.size == 1) "that connection" else "those connections"
    return "You are connected to $all through the hub. This ends $ended, and you can $again " +
        "only when this app reaches $all directly."
}

@Composable
internal fun Reaching(
    owner: HubOwner,
    hub: String,
    machines: List<Machine>,
    picture: HubPicture,
    known: List<NamedComputer>,
) {
    val now = clock(60_000L)
    val reach = owner.choice.state.collectAsState().value.reach
    var ending by rememberSaveable { mutableStateOf<Pair<String, String>?>(null) }
    val old = hub in picture.states && hub !in picture.withReach
    val allEnd = endsWay(throughHub(machines))
    Group("When a computer cannot be reached directly")
    SwitchRow(
        "Reach my computers through the hub",
        "hub-reach",
        reach.on,
        if (old) "Update the server on the hub first"
        else "The SSH server of each computer can then be reached from the hub",
        enabled = reach.on || !old,
    ) { on ->
        if (!on && allEnd != null) ending = hub to allEnd else owner.computers.letReach(on)
    }
    if (reach.on && !reach.used) {
        HubWords("It was switched on on another of your devices. This phone does not use it yet.")
        Action(
            "Use it on this phone",
            "hub-reach-confirm",
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        ) {
            owner.computers.letReach(true)
        }
    }
    if (reach.used)
        for ((computer, text, on) in reachedPlaces(hub, known, picture, reach.leftOut, now)) {
            val id = computer.computer
            key(id) {
                val ends = endsWay(throughHub(machines, id))
                if (on == null) HubSide(computer.name, text, Modifier.testTag("hub-reach-$id")) {}
                else
                    SwitchRow(computer.name, "hub-reach-$id", on, text) { wanted ->
                        if (!wanted && ends != null) ending = id to ends
                        else owner.computers.leaveOut(id, !wanted)
                    }
            }
        }
    ending?.let { (computer, ends) ->
        Confirm(ends, "Switch off", { ending = null }) {
            ending = null
            if (computer == hub) owner.computers.letReach(false)
            else owner.computers.leaveOut(computer, true)
        }
    }
}
