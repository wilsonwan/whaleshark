package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.ANDROID_APP_NAME

/**
 * Receives lines that hold the app's name and version, the connection's name and the address, and a
 * classification. Never a password, an answer, key material, a protocol body, a banner, a
 * question's text or standard error.
 */
fun interface ConnectionLog {
    fun line(text: String)
}

internal fun ConnectionLog.note(
    appVersion: String,
    entry: MachineEntry,
    address: Address,
    what: String,
) = line("$ANDROID_APP_NAME $appVersion ${entry.name} $address: $what")

/** Whether the phone has an active VPN network. */
fun interface Vpn {
    fun active(): Boolean
}
