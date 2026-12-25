package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DeviceList
import java.io.File
import java.io.IOException
import java.security.MessageDigest

private const val MARK_LENGTH = 32

/** What a server calls the device that started with [bootId], see `Device.mark` in the protocol. */
internal fun markOf(bootId: String): String =
    MessageDigest.getInstance("SHA-256")
        .digest("whaleshark ${bootId.trim()}".toByteArray())
        .toHexString()
        .take(MARK_LENGTH)

/** The mark of the phone that this app runs on, or null where Android does not tell it. */
internal fun readOwnMark(): String? =
    try {
        markOf(File("/proc/sys/kernel/random/boot_id").readText())
    } catch (_: IOException) {
        null
    }

/** Without the device that has the mark [own], which cannot show its own screen on itself. */
internal fun DeviceList.without(own: String?): DeviceList =
    if (own == null) this else copy(devices = devices.filter { it.mark != own })
