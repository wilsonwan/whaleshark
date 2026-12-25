package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DeviceQuality
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.attachDevice
import io.github.wilsonwan.whaleshark.protocol.detachDevice
import io.github.wilsonwan.whaleshark.protocol.giveDeviceBack
import io.github.wilsonwan.whaleshark.protocol.listDevices
import io.github.wilsonwan.whaleshark.protocol.unwatchDevices
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class DeviceCalls
internal constructor(
    private val client: SessionClient,
    private val worker: CoroutineDispatcher,
    /** A number for [attach] that no other transfer of the connection has. */
    val transfer: () -> Long,
) {
    private suspend fun <T> on(source: Connected, call: SessionCall<T>) =
        withContext(worker) { client.call(call, writeOn = source) }

    /** From then on [MachineLink.events] tells each later list, until [unwatch]. */
    suspend fun watch(source: Connected) = on(source, listDevices(watch = true))

    suspend fun unwatch(source: Connected) = on(source, unwatchDevices())

    /** The screen comes over [MachineLink.terminalOutput], in data frames of [transfer]. */
    suspend fun attach(source: Connected, id: String, transfer: Long, quality: DeviceQuality) =
        on(source, attachDevice(id, transfer, quality))

    /** Lets the agent go on that waits because the person used the device. */
    suspend fun giveBack(source: Connected, id: String) = on(source, giveDeviceBack(id))

    suspend fun detach(source: Connected, transfer: Long) = on(source, detachDevice(transfer))
}
