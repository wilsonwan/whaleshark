package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.ANDROID_APP_NAME

/**
 * Receives lines that hold the app's name and version, the connection's name and the address, and a
 * classification. Never a password, an answer, key material, a protocol body, a banner, a
 * question's text or standard error. The connection's name is cut to [MAX_MESSAGE_LENGTH]
 * characters, with each control character replaced by `?`.
 */
fun interface ConnectionLog {
    fun line(text: String)
}

internal fun ConnectionLog.note(
    appVersion: String,
    entry: MachineEntry,
    address: Address,
    what: String,
) {
    val name = cutMessage(serverText(entry.name).replace('\n', '?'))
    line("$ANDROID_APP_NAME $appVersion $name $address: $what")
}

fun interface Vpn {
    fun active(): Boolean
}
