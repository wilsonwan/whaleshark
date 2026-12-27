package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.computers.JoinResult
import io.github.wilsonwan.whaleshark.computers.OtherComputers
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.HubComputers
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull

internal data class HubDevice(val key: String, val name: String, val kind: String) {
    fun label(own: String?) = if (key == own) "$name (this phone)" else name
}

internal fun Hub.Devices.reached(name: String, picture: HubPicture): List<String> {
    val members = picture.states[list?.hub]?.members.orEmpty()
    return listOf(name) +
        computers
            .filter { it.on == true }
            .map { report ->
                members.find { it.computer == report.computer }?.name ?: report.computer
            }
}

internal fun Hub.Devices.progress(picture: HubPicture): List<String> = buildList {
    val devices = list ?: return@buildList
    val removed = devices.removed
    val members = picture.states[devices.hub]?.members.orEmpty()
    for (report in computers) {
        if (report.on != true) continue
        val id = report.computer
        val name = members.find { it.computer == id }?.name ?: id
        if (removed.values.any { it > report.applied }) add("Still to do on $name")
        if (report.elsewhere.any { it in removed })
            add("A key you added by hand still works on $name. Remove it there.")
        report.problem?.let { add("$name: $it") }
    }
}

/** One connection to the hub chosen on this phone. */
internal class HubDevices(
    val hub: String,
    private val connection: MachineState.Connected,
    private val computers: HubComputers,
    private val shell: Shell,
    private val others: OtherComputers,
    private val app: () -> String,
) {
    var status by mutableStateOf<Hub.Devices?>(null)
        private set

    var own by mutableStateOf<String?>(null)
        private set

    private var actionProblem by mutableStateOf<String?>(null)
    private var saveProblem by mutableStateOf<String?>(null)
    var problem: String?
        get() = actionProblem ?: saveProblem
        set(value) {
            actionProblem = value
        }

    var readingProblem by mutableStateOf<String?>(null)
        private set

    private val refresh = Channel<Unit>(Channel.CONFLATED)

    private suspend fun <T> call(call: SessionCall<T>) = computers.deviceCall(hub, connection, call)

    suspend fun approve(device: HubDevice): String? {
        val result = call(Hub.approveDevice(device.key, device.name, device.kind, app()))
        refresh.trySend(Unit)
        return (result as? SessionResult.Failure)?.message
    }

    suspend fun remove(device: HubDevice) {
        problem =
            when (val result = call(Hub.removeDevice(device.key))) {
                is SessionResult.Failure -> result.message
                is SessionResult.Success ->
                    if (result.value.keyElsewhere)
                        "A key for ${device.name} was added by hand on the hub. Remove it there."
                    else null
            }
        refresh.trySend(Unit)
    }

    suspend fun follow() {
        val seen = mutableMapOf<String, Discovery>()
        while (true) {
            own = shell.keys.ownPublicKey()
            val result = call(Hub.devices())
            readingProblem = (result as? SessionResult.Failure)?.message
            val next = (result as? SessionResult.Success)?.value
            val list = next?.list
            if (list != null && list.hub == hub && list.seq >= (status?.list?.seq ?: 0)) {
                status = next
                if (list.devices.any { it.key == own }) discover(next, seen)
                else {
                    seen.clear()
                    others.fromHub(emptyList())
                    saveProblem = null
                }
            }
            withTimeoutOrNull(3.seconds) { refresh.receive() }
        }
    }

    private data class Discovery(val computer: ListedComputer, val receipt: Hub.Receipt?)

    private suspend fun discover(status: Hub.Devices, seen: MutableMap<String, Discovery>) {
        val result = call(Hub.deviceComputers())
        if (result is SessionResult.Failure) {
            readingProblem = result.message
            return
        }
        val descriptions =
            (result as SessionResult.Success)
                .value
                .distinctBy { it.id }
                .filter { it.id != hub && it.canConnect }
        others.fromHub(descriptions)
        seen.keys.retainAll(descriptions.map { it.id }.toSet())
        var failure: String? = null
        for (computer in descriptions) {
            currentCoroutineContext().ensureActive()
            val receipt = status.computers.find { it.computer == computer.id }
            val discovery = Discovery(computer, receipt)
            val previous = seen.put(computer.id, discovery)
            if (previous == discovery) continue
            when (val joined = shell.fromHub(computer)) {
                JoinResult.OtherKey ->
                    if (previous?.computer != computer) shell.prompts.changed(computer)
                is JoinResult.NotSaved -> {
                    seen.remove(computer.id)
                    failure = joined.message
                }
                else -> Unit
            }
        }
        saveProblem = failure
    }
}
