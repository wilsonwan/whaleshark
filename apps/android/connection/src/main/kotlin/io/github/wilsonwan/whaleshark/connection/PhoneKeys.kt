package io.github.wilsonwan.whaleshark.connection

import com.google.crypto.tink.subtle.Ed25519Sign
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

const val SSH_KEY_TYPE = "ssh-ed25519"
const val MAX_KEY_COMMENT_LENGTH = 64

private const val SEED_BYTES = 32
private const val PUBLIC_KEY_BYTES = 32
private const val MAX_SEALED_BYTES = 1024

class KeyUnreadableException(message: String, cause: Throwable? = null) : Exception(message, cause)

class PhoneKey(publicKey: ByteArray, deviceModel: String = "") {
    private val key = publicKey.copyOf()

    init {
        require(key.size == PUBLIC_KEY_BYTES) { "An Ed25519 public key is $PUBLIC_KEY_BYTES bytes" }
    }

    val publicKey: ByteArray
        get() = key.copyOf()

    val blob: ByteArray = sshString(SSH_KEY_TYPE) + sshString(key)

    val fingerprint: String = fingerprintOf(blob)

    val openSshLine: String =
        "$SSH_KEY_TYPE ${Base64.getEncoder().encodeToString(blob)} ${comment(deviceModel)}"

    override fun equals(other: Any?) = other is PhoneKey && key.contentEquals(other.key)

    override fun hashCode() = key.contentHashCode()

    override fun toString() = "PhoneKey($fingerprint)"
}

private val outsideComment = Regex("[^A-Za-z0-9._-]")

private fun comment(deviceModel: String): String =
    (if (deviceModel.isEmpty()) "whaleshark"
        else "whaleshark-" + deviceModel.replace(outsideComment, "-"))
        .take(MAX_KEY_COMMENT_LENGTH)

sealed interface PhoneKeyState {
    data object None : PhoneKeyState

    data object Unreadable : PhoneKeyState

    data class Present(val key: PhoneKey) : PhoneKeyState
}

/**
 * Keeps the phone's one key in [folder], its seed sealed by [sealer]. Every call blocks on files
 * and the sealer.
 */
class PhoneKeys(
    private val folder: File,
    private val sealer: KeySealer,
    private val deviceModel: String,
    private val random: SecureRandom = SecureRandom(),
) {
    private val lock = Any()
    private val publicFile = folder.resolve(PUBLIC_FILE)
    private val sealedFile = folder.resolve(SEALED_FILE)

    /**
     * [PhoneKeyState.None] when there is no key or only its public half, [PhoneKeyState.Unreadable]
     * when the files are damaged or the seal does not open to the stored public key.
     */
    fun read(): PhoneKeyState = synchronized(lock) { readLocked() }

    /**
     * Makes the key when there is none. Throws [KeyUnreadableException] and overwrites nothing when
     * [read] is unreadable.
     */
    fun getOrMake(): PhoneKey =
        synchronized(lock) {
            when (val state = readLocked()) {
                PhoneKeyState.None -> make()
                PhoneKeyState.Unreadable -> throw unreadable()
                is PhoneKeyState.Present -> state.key
            }
        }

    fun makeNew(): PhoneKey =
        synchronized(lock) {
            try {
                sealer.discard()
            } catch (e: Exception) {
                throw KeyUnreadableException("The phone's old key cannot be removed", e)
            }
            sealedFile.delete()
            make()
        }

    /** The raw 64-byte signature of [data]. */
    fun sign(data: ByteArray): ByteArray =
        synchronized(lock) {
            withSeed { seed, _ -> Ed25519Sign(seed).sign(data) }
        }

    private fun readLocked(): PhoneKeyState {
        if (!sealedFile.exists()) return PhoneKeyState.None
        return try {
            withSeed { _, key -> PhoneKeyState.Present(key) }
        } catch (_: KeyUnreadableException) {
            PhoneKeyState.Unreadable
        }
    }

    private fun <T> withSeed(use: (ByteArray, PhoneKey) -> T): T {
        val publicKey = readStored(publicFile, PUBLIC_KEY_BYTES)
        val sealed = readStored(sealedFile, MAX_SEALED_BYTES)
        val seed =
            try {
                sealer.open(sealed)
            } catch (e: Exception) {
                throw KeyUnreadableException("The phone's key cannot be opened", e)
            }
        try {
            if (seed.size != SEED_BYTES)
                throw KeyUnreadableException("The phone's key has the wrong size")
            val pair = Ed25519Sign.KeyPair.newKeyPairFromSeed(seed)
            if (!MessageDigest.isEqual(pair.publicKey, publicKey)) {
                throw KeyUnreadableException("The phone's key does not match its public half")
            }
            return use(seed, PhoneKey(publicKey, deviceModel))
        } finally {
            seed.fill(0)
        }
    }

    private fun unreadable() = KeyUnreadableException("The phone's key cannot be read")

    private fun readStored(file: File, max: Int): ByteArray {
        val bytes =
            try {
                if (file.isFile) readUnlessLarger(file, max) else null
            } catch (e: IOException) {
                throw KeyUnreadableException("The phone's key cannot be read", e)
            }
        if (bytes == null || bytes.isEmpty()) throw unreadable()
        return bytes
    }

    private fun make(): PhoneKey {
        val seed = ByteArray(SEED_BYTES)
        try {
            random.nextBytes(seed)
            val publicKey = Ed25519Sign.KeyPair.newKeyPairFromSeed(seed).publicKey
            val sealed =
                try {
                    sealer.seal(seed)
                } catch (e: Exception) {
                    throw KeyUnreadableException("The phone's key cannot be sealed", e)
                }
            if (sealed.isEmpty() || sealed.size > MAX_SEALED_BYTES) {
                throw KeyUnreadableException("The phone's key cannot be sealed")
            }
            writePrivateFile(publicFile, publicKey)
            writePrivateFile(sealedFile, sealed)
            return PhoneKey(publicKey, deviceModel)
        } finally {
            seed.fill(0)
        }
    }

    private companion object {
        const val PUBLIC_FILE = "phone-key.pub"
        const val SEALED_FILE = "phone-key.sealed"
    }
}
