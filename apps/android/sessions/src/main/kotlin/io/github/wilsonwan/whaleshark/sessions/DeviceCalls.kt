package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DeviceConditionChange
import io.github.wilsonwan.whaleshark.protocol.DeviceQuality
import io.github.wilsonwan.whaleshark.protocol.EmulatorSettings
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.attachDevice
import io.github.wilsonwan.whaleshark.protocol.cancelDeviceTools
import io.github.wilsonwan.whaleshark.protocol.changeEmulator
import io.github.wilsonwan.whaleshark.protocol.connectPhone
import io.github.wilsonwan.whaleshark.protocol.createEmulator
import io.github.wilsonwan.whaleshark.protocol.deleteEmulator
import io.github.wilsonwan.whaleshark.protocol.detachDevice
import io.github.wilsonwan.whaleshark.protocol.deviceConditions
import io.github.wilsonwan.whaleshark.protocol.giveDeviceBack
import io.github.wilsonwan.whaleshark.protocol.installDeviceTools
import io.github.wilsonwan.whaleshark.protocol.listDevices
import io.github.wilsonwan.whaleshark.protocol.listMoreVersions
import io.github.wilsonwan.whaleshark.protocol.offerDeviceTools
import io.github.wilsonwan.whaleshark.protocol.pairPhone
import io.github.wilsonwan.whaleshark.protocol.pasteDesktop
import io.github.wilsonwan.whaleshark.protocol.setDeviceCondition
import io.github.wilsonwan.whaleshark.protocol.setEmulatorsAtOnce
import io.github.wilsonwan.whaleshark.protocol.startDesktop
import io.github.wilsonwan.whaleshark.protocol.startEmulator
import io.github.wilsonwan.whaleshark.protocol.stopEmulator
import io.github.wilsonwan.whaleshark.protocol.takeDesktop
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

    suspend fun conditions(source: Connected, transfer: Long, change: DeviceConditionChange?) =
        on(
            source,
            if (change == null) deviceConditions(transfer)
            else setDeviceCondition(transfer, change),
        )

    suspend fun take(source: Connected, transfer: Long) = on(source, takeDesktop(transfer))

    suspend fun paste(source: Connected, transfer: Long, text: String) =
        client.call(pasteDesktop(transfer, text), writeOn = source)

    /** Lets the agent go on that waits because the person used the device. */
    suspend fun giveBack(source: Connected, id: String) = on(source, giveDeviceBack(id))

    /** Gives the id that the emulator has from then on. */
    suspend fun start(source: Connected, id: String) = on(source, startEmulator(id))

    suspend fun desktop(source: Connected, session: String) = on(source, startDesktop(session))

    suspend fun stop(source: Connected, id: String) = on(source, stopEmulator(id))

    /** Gives the id of the new emulator, which is off. */
    suspend fun create(source: Connected, settings: EmulatorSettings) =
        on(source, createEmulator(settings))

    /** Gives the id that the emulator has from then on. */
    suspend fun change(
        source: Connected,
        id: String,
        settings: EmulatorSettings,
        expected: EmulatorSettings?,
    ) = on(source, changeEmulator(id, settings, expected))

    suspend fun delete(source: Connected, id: String) = on(source, deleteEmulator(id))

    suspend fun setAtOnce(source: Connected, count: Int) = on(source, setEmulatorsAtOnce(count))

    /** Without an [address] the server looks for the phone, which takes some seconds. */
    suspend fun pair(source: Connected, code: String, address: String?) =
        on(source, pairPhone(code, address))

    suspend fun connect(source: Connected, address: String) = on(source, connectPhone(address))

    /** The versions of Android that the server can install for new emulators. */
    suspend fun moreVersions(source: Connected) = on(source, listMoreVersions())

    /** What the installation of a [version] is, or without one that of what the computer lacks. */
    suspend fun offerTools(source: Connected, version: String?) =
        on(source, offerDeviceTools(version))

    /** Accepts the terms of the [offer] and begins to install it, for the [emulator] if given. */
    suspend fun installTools(source: Connected, offer: String, emulator: EmulatorSettings?) =
        on(source, installDeviceTools(offer, emulator))

    suspend fun cancelTools(source: Connected) = on(source, cancelDeviceTools())

    suspend fun detach(source: Connected, transfer: Long) = on(source, detachDevice(transfer))
}
