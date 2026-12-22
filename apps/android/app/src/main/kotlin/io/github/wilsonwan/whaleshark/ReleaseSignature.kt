package io.github.wilsonwan.whaleshark

import com.google.crypto.tink.subtle.Ed25519Verify
import java.nio.BufferUnderflowException
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.util.Base64

private const val ALGORITHM = "ssh-ed25519"
private const val HASH = "sha512"
private const val BEGIN = "-----BEGIN SSH SIGNATURE-----"
private const val END = "-----END SSH SIGNATURE-----"
private val magic = "SSHSIG".encodeToByteArray()
private val lineBreak = Regex("\r?\n")
private val lastBreak = Regex("\r?\n\\z")
private val keyLine = Regex("ssh-ed25519 ([A-Za-z0-9+/=]+) ([a-z-]+)(?:\r?\n)?")

/** The most bytes a release key file and an `SHA256SUMS.sig` may have. */
internal const val KEY_LIMIT = 1024
internal const val SIGNATURE_LIMIT = 4096

private fun decode(text: String): ByteArray {
    val bytes = Base64.getDecoder().decode(text)
    require(bytes.isNotEmpty() && Base64.getEncoder().encodeToString(bytes) == text)
    return bytes
}

private fun ByteBuffer.take(length: Int): ByteArray {
    require(length in 0..remaining())
    return ByteArray(length).also(::get)
}

private fun ByteBuffer.field() = take(getInt())

private fun ByteBuffer.text() = String(field(), Charsets.ISO_8859_1)

private fun ByteBuffer.end() = require(!hasRemaining())

private fun field(bytes: ByteArray) = ByteBuffer.allocate(4).putInt(bytes.size).array() + bytes

private fun field(text: String) = field(text.encodeToByteArray())

/**
 * The Ed25519 key that signs one channel's releases, with OpenSSH's signature format. Its
 * signatures use that channel's namespace, so one made for the other channel fails.
 */
internal class ReleaseKey
private constructor(private val blob: ByteArray, raw: ByteArray, private val namespace: String) {
    private val verifier = Ed25519Verify(raw)

    /** Whether [signature], an armoured `ssh-keygen -Y sign` file, is this key's over [message]. */
    fun signs(message: ByteArray, signature: String) =
        try {
            verify(message, signature)
            true
        } catch (_: IllegalArgumentException) {
            false
        } catch (_: BufferUnderflowException) {
            false
        } catch (_: GeneralSecurityException) {
            false
        }

    private fun verify(message: ByteArray, signature: String) {
        require(signature.encodeToByteArray().size <= SIGNATURE_LIMIT)
        val lines = signature.replace(lastBreak, "").split(lineBreak)
        val body = lines.drop(1).dropLast(1)
        require(lines.first() == BEGIN && lines.last() == END)
        require(body.isNotEmpty() && body.none(String::isEmpty))
        val envelope = ByteBuffer.wrap(decode(body.joinToString("")))
        require(envelope.take(magic.size).contentEquals(magic))
        require(envelope.getInt() == 1)
        require(envelope.field().contentEquals(blob))
        require(envelope.text() == namespace)
        require(envelope.field().isEmpty())
        require(envelope.text() == HASH)
        val inner = ByteBuffer.wrap(envelope.field())
        envelope.end()
        require(inner.text() == ALGORITHM)
        val bytes = inner.field()
        require(bytes.size == Ed25519Verify.SIGNATURE_LEN)
        inner.end()
        val digest = MessageDigest.getInstance("SHA-512").digest(message)
        verifier.verify(bytes, magic + field(namespace) + field("") + field(HASH) + field(digest))
    }

    companion object {
        /**
         * Reads a one-line OpenSSH public key, or gives null when it is not a key of [channel],
         * whose comment is that channel's namespace.
         */
        fun read(text: String, channel: ReleaseChannel = ReleaseChannel.STABLE): ReleaseKey? =
            try {
                require(text.encodeToByteArray().size <= KEY_LIMIT)
                val (encoded, comment) = requireNotNull(keyLine.matchEntire(text)).destructured
                require(comment == channel.namespace)
                val blob = decode(encoded)
                val fields = ByteBuffer.wrap(blob)
                require(fields.text() == ALGORITHM)
                val raw = fields.field()
                require(raw.size == Ed25519Verify.PUBLIC_KEY_LEN)
                fields.end()
                ReleaseKey(blob, raw, channel.namespace)
            } catch (_: IllegalArgumentException) {
                null
            } catch (_: BufferUnderflowException) {
                null
            }
    }
}
