package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.BuildOpening
import io.github.wilsonwan.whaleshark.protocol.DEVICES
import io.github.wilsonwan.whaleshark.protocol.DEVICE_PHONES
import io.github.wilsonwan.whaleshark.protocol.DEVICE_USE
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceChange
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DeviceList
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.DeviceTools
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

/** The way to the devices of a computer. Without [runs] none of them can be seen now. */
internal class DeviceWay(val label: String, val runs: Boolean, val open: () -> Unit)

private val legacyRunningId = Regex("emulator-[0-9]+:(Whaleshark_[a-f0-9]{8})")

internal val Device.emulatorId
    get() = offId ?: legacyRunningId.matchEntire(id)?.let { "avd:${it.groupValues[1]}" } ?: id

/** The new ids of the emulators that have another one than [before], as they started or ended. */
internal fun DeviceList.movedSince(before: DeviceList?): Map<String, String> {
    fun DeviceList.withoutThoseOf(other: DeviceList) = devices.filter { one ->
        one.kind == DeviceKind.EMULATOR &&
            other.devices.none { it.id == one.id && it.name == one.name }
    }
    if (before == null) return emptyMap()
    val new = withoutThoseOf(before)
    return before
        .withoutThoseOf(this)
        .mapNotNull { old ->
            new.singleOrNull {
                    if (old.emulatorId != old.id || it.emulatorId != it.id)
                        old.emulatorId == it.emulatorId
                    else
                        it.name == old.name &&
                            (old.state == DeviceState.OFF) != (it.state == DeviceState.OFF)
                }
                ?.let { old.id to it.id }
        }
        .toMap()
}

/** The devices of a computer, and which of them the page of each session shows. */
internal class DeviceBook(val machine: MachineSessions) {
    private val calls = machine.actions.devices
    private val ownMark by lazy(::readOwnMark)
    private var source by mutableStateOf<Connected?>(null)

    /** The last list there was, which outlasts its connection. It leaves out this phone itself. */
    var list by mutableStateOf<DeviceList?>(null)
        private set

    /** The device on the page of a session. Without one the page shows all devices. */
    val shown = mutableStateMapOf<String, String>()

    /**
     * The device that each build was last opened on, for servers that do not number the openings.
     */
    val buildDevices = mutableStateMapOf<String, String>()

    /**
     * The emulator that the person started in the list of a session, which shows it once it runs.
     */
    val awaited = mutableStateMapOf<String, String>()

    val emulators = EmulatorDesk(machine, this)
    val phones = PhoneDesk(machine)

    /** Every device there was, also after it stopped. */
    private val known = mutableStateMapOf<String, Device>()
    private var screen: ShownDevice? = null
    private var leaving: Job? = null

    /** The device that the person controls here. */
    var taken by mutableStateOf<String?>(null)
        private set

    /** Whether [list] is what the server says now. */
    fun isLive(connection: Connected?) = connection != null && connection === source

    /** Whether a real phone can be connected to the computer now. */
    fun takesPhones(connection: Connected?) =
        isLive(connection) &&
            DEVICE_PHONES in connection?.features.orEmpty() &&
            list?.tools == DeviceTools.READY

    /** The devices whose screen can be seen now. */
    fun ready(connection: Connected?) =
        if (isLive(connection)) list?.devices.orEmpty().filter { it.state == DeviceState.READY }
        else emptyList()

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

    fun show(session: String, id: String) {
        shown[session] = id
        awaited.remove(session)
    }

    /** The way to the page of [session], or null where no device runs and none can be added. */
    fun way(session: String, connection: Connected?, openPage: () -> Unit): DeviceWay? {
        val ready = ready(connection)
        val canMake = isLive(connection) && (list?.emulators ?: list?.setup) != null
        if (ready.isEmpty() && !canMake && !takesPhones(connection)) return null
        val used = ready.find { it.use?.session == session }
        val only = used ?: ready.singleOrNull { it.kind == DeviceKind.EMULATOR }
        return DeviceWay(if (only != null) "Device" else "Devices", ready.isNotEmpty()) {
            val pending = awaited[session]
            val device =
                if (pending != null) ready.find { it.id == pending || it.offId == pending }
                else used ?: ready.find { it.id == shown[session] } ?: only
            if (device == null) shown.remove(session) else show(session, device.id)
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
        val others = next.without(ownMark)
        val before = list
        val moved = others.movedSince(before)
        Snapshot.withMutableSnapshot {
            source = connection
            list = others
            for (device in others.devices) {
                val previous = known.put(device.id, device)
                val opening = device.opened ?: continue
                if (opening == previous?.opened) continue
                if (
                    opening.state == BuildOpening.STARTING ||
                        opening.state == BuildOpening.INSTALLING
                )
                    buildDevices[opening.build] = device.id
            }
            for (places in listOf(shown, awaited, buildDevices)) for ((session, id) in
                places.toMap()) moved[id]?.let { places[session] = it }
            for ((session, id) in awaited.toMap()) {
                val current = find(id)
                val queued = before?.devices?.find { it.id == id }?.waitsFor != null
                val cancelled =
                    queued &&
                        (current == null ||
                            (current.state == DeviceState.OFF && current.waitsFor == null))
                if (current?.failure != null || cancelled) awaited.remove(session)
            }
            if (taken in moved) taken = null
            emulators.follow(others)
        }
    }
}
