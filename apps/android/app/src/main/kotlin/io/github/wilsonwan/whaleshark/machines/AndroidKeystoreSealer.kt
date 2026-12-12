package io.github.wilsonwan.whaleshark.machines

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import io.github.wilsonwan.whaleshark.connection.KeySealer
import java.security.KeyStore
import java.security.KeyStoreException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEY_STORE = "AndroidKeyStore"
private const val ALIAS = "whaleshark-phone-key"
private const val TRANSFORMATION = "AES/GCM/NoPadding"
private const val KEY_BITS = 256
private const val NONCE_BYTES = 12
private const val TAG_BITS = 128

/**
 * AES-256-GCM under a key that stays in the Android Keystore and needs no unlock. Sealed bytes are
 * the nonce, then the ciphertext with its tag.
 */
class AndroidKeystoreSealer : KeySealer {
    override fun seal(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, find() ?: make())
        val nonce = cipher.iv
        check(nonce.size == NONCE_BYTES) { "The nonce is not $NONCE_BYTES bytes" }
        return nonce + cipher.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
        val key = find() ?: throw KeyStoreException("The key is gone")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(
            Cipher.DECRYPT_MODE,
            key,
            GCMParameterSpec(TAG_BITS, sealed, 0, NONCE_BYTES),
        )
        return cipher.doFinal(sealed, NONCE_BYTES, sealed.size - NONCE_BYTES)
    }

    override fun discard() = keyStore().deleteEntry(ALIAS)

    private fun keyStore() = KeyStore.getInstance(KEY_STORE).apply { load(null) }

    private fun find(): SecretKey? = keyStore().getKey(ALIAS, null) as SecretKey?

    private fun make(): SecretKey {
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec =
            KeyGenParameterSpec.Builder(ALIAS, purposes)
                .setKeySize(KEY_BITS)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(false)
                .build()
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEY_STORE)
        generator.init(spec)
        return generator.generateKey()
    }
}
