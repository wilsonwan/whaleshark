package io.github.wilsonwan.whaleshark.connection

const val MAX_HOST_KEY_TYPE_LENGTH = 64
const val MAX_HOST_KEY_BYTES = 8192

/** A server's public key: its SSH algorithm name and its wire encoding. */
class HostKey(val type: String, blob: ByteArray) {
    private val bytes = blob.copyOf()

    init {
        require(type.length in 1..MAX_HOST_KEY_TYPE_LENGTH) {
            "A host key type is 1 to $MAX_HOST_KEY_TYPE_LENGTH characters"
        }
        require(bytes.size in 1..MAX_HOST_KEY_BYTES) {
            "A host key is 1 to $MAX_HOST_KEY_BYTES bytes"
        }
    }

    val blob: ByteArray
        get() = bytes.copyOf()

    val fingerprint: String = fingerprintOf(bytes)

    override fun equals(other: Any?) =
        other is HostKey && type == other.type && bytes.contentEquals(other.bytes)

    override fun hashCode() = 31 * type.hashCode() + bytes.contentHashCode()

    override fun toString() = "HostKey($type $fingerprint)"
}
