package io.github.wilsonwan.whaleshark.connection

import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SoftwareSealer : KeySealer {
    private var key: SecretKey? = null

    var discards = 0
        private set

    override fun seal(plain: ByteArray): ByteArray {
        val key =
            this.key
                ?: KeyGenerator.getInstance("AES")
                    .apply { init(256) }
                    .generateKey()
                    .also { this.key = it }
        val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, nonce))
        return nonce + cipher.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
        val key = checkNotNull(key) { "The key is gone" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed.copyOf(12)))
        return cipher.doFinal(sealed, 12, sealed.size - 12)
    }

    override fun discard() {
        discards++
        key = null
    }
}
