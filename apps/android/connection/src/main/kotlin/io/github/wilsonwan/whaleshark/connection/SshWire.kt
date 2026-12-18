package io.github.wilsonwan.whaleshark.connection

import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.Base64

internal fun sshString(bytes: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(4 + bytes.size)
    for (shift in intArrayOf(24, 16, 8, 0)) out.write(bytes.size ushr shift)
    out.write(bytes)
    return out.toByteArray()
}

internal fun sshString(text: String) = sshString(text.toByteArray(Charsets.US_ASCII))

internal fun fingerprintOf(blob: ByteArray): String =
    "SHA256:" +
        Base64.getEncoder()
            .withoutPadding()
            .encodeToString(MessageDigest.getInstance("SHA-256").digest(blob))
