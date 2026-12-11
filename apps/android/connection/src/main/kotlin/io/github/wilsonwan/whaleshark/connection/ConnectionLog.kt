package io.github.wilsonwan.whaleshark.connection

/**
 * Receives lines that hold the app's name and version, the connection's name and the address, and a
 * classification. Never a password, an answer, key material, a protocol body, a banner, a
 * question's text or standard error.
 */
fun interface ConnectionLog {
    fun line(text: String)
}

fun interface Vpn {
    fun active(): Boolean
}
