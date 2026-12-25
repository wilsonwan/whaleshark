package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DEVICES
import io.github.wilsonwan.whaleshark.protocol.DEVICE_USE
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceChange
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DeviceList
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.LEFT_OUT_EVENT
import io.github.wilsonwan.whaleshark.protocol.readDeviceChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonPrimitive

internal class DeviceWay(val label: String, val open: () -> Unit)

/** The devices of a computer, and which of them the page of each session shows. */
internal class DeviceBook(private val machine: MachineSessions) {
    private val calls = machine.actions.devices
    private val ownMark by lazy(::readOwnMark)
    private var source by mutableStateOf<Connected?>(null)

    /** The last list there was, which outlasts its connection. It leaves out this phone itself. */
    var list by mutableStateOf<DeviceList?>(null)
        private set

    /** The device on the page of a session. Without one the page shows all devices. */
    val shown = mutableStateMapOf<String, String>()

    /** Every device there was, also after it stopped. */
    private val known = mutableStateMapOf<String, Device>()
    private var screen: ShownDevice? = null
    private var leaving: Job? = null

    /** The device that the person controls here. */
    var taken by mutableStateOf<String?>(null)
        private set

    /** The devices whose screen can be seen now. */
    fun ready(connection: Connected?) =
        if (connection == null || connection !== source) emptyList()
        else list?.devices.orEmpty().filter { it.state == DeviceState.READY }

    fun find(id: String): Device? = list?.devices?.find { it.id == id }

    fun name(id: String) = known[id]?.name ?: "Device"

    /** The screen of the device [id]. The same one as before when that was the last. */
    fun screen(id: String) =
        screen?.takeIf { it.id == id } ?: ShownDevice(machine, id).also { screen = it }

    /**
     * The person controls the device [id] from now on, and an agent waits. A screen that is off
     * stays so until the first touch.
     */
    fun take(id: String) {
        taken = id
        if (find(id)?.isAsleep != true) screen(id).act(DeviceInputs.arrive())
    }

    /** Whether the person controls the device on the page of [session]. */
    fun isTakenBy(session: String?) = taken != null && shown[session] == taken

    fun letGo(id: String) {
        if (taken == id) taken = null
    }

    /** Ends what [take] began, and an agent goes on at once. */
    fun giveBack(id: String, connection: Connected?) {
        letGo(id)
        if (connection != null && DEVICE_USE in connection.features)
            machine.scope.launch { calls.giveBack(connection, id) }
    }

    /** The way to the page of [session], or null while there is no device to see. */
    fun way(session: String, connection: Connected?, openPage: () -> Unit): DeviceWay? {
        val ready =
            ready(connection).ifEmpty {
                return null
            }
        val used = ready.find { it.use?.session == session }
        val only = used ?: ready.singleOrNull { it.kind == DeviceKind.EMULATOR }
        return DeviceWay(if (only != null) "Device" else "Devices") {
            val device = used ?: ready.find { it.id == shown[session] } ?: only
            if (device == null) shown.remove(session) else shown[session] = device.id
            openPage()
        }
    }

    /** Keeps [list] up to date until it is cancelled. */
    suspend fun follow(connection: Connected) {
        if (DEVICES !in connection.features) return
        leaving?.join()
        try {
            withContext(machine.worker) { listen(connection) }
        } finally {
            leaving = machine.scope.launch { calls.unwatch(connection) }
        }
    }

    private suspend fun listen(connection: Connected): Unit = coroutineScope {
        val again = Channel<Unit>(Channel.CONFLATED)
        val changes = AtomicInteger()
        fun heard(event: Event) {
            if (event.name == LEFT_OUT_EVENT) {
                val name = event.data["name"]?.jsonPrimitive?.content.orEmpty()
                if (name.startsWith("devices.")) again.trySend(Unit)
                return
            }
            val change = readDeviceChange(event) as? DeviceChange.Changed ?: return
            changes.incrementAndGet()
            learn(connection, change.list)
        }
        launch(start = CoroutineStart.UNDISPATCHED) { machine.link.events.collect(::heard) }
        while (true) {
            val before = changes.get()
            val reply = calls.watch(connection)
            if (reply is Success)
                if (changes.get() == before) learn(connection, reply.value) else again.trySend(Unit)
            again.receive()
        }
    }

    private fun learn(connection: Connected, next: DeviceList) {
        source = connection
        val others = next.without(ownMark)
        list = others
        for (device in others.devices) known[device.id] = device
    }
}
