package io.github.wilsonwan.whaleshark.connection

import com.google.crypto.tink.subtle.Ed25519Verify
import java.io.ByteArrayOutputStream
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.InvalidParameterException
import java.security.PrivateKey
import java.security.Provider
import java.security.PublicKey
import java.security.Security
import java.security.SignatureException
import java.security.SignatureSpi

private const val ALGORITHM = "Ed25519"

/** A `SubjectPublicKeyInfo` of an Ed25519 key up to its 32 key bytes (RFC 8410). */
private val keyPrefix = "302a300506032b6570032100".hexToByteArray()

/**
 * Verifies Ed25519 signatures with any X.509 encoded key, after every other provider. sshlib asks
 * the platform for this to check a server's host key, and the providers of Android 14 have it for
 * no key from outside the Android Keystore.
 */
@Suppress("DEPRECATION") // Android 14 has no other constructor of Provider.
internal class Ed25519Verification : Provider(NAME, 1.0, "Verifies Ed25519 signatures") {
    init {
        putService(
            object :
                Service(
                    this,
                    "Signature",
                    ALGORITHM,
                    Ed25519Verifier::class.java.name,
                    null,
                    null,
                ) {
                override fun newInstance(constructorParameter: Any?) = Ed25519Verifier()
            }
        )
    }

    companion object {
        const val NAME = "WhalesharkEd25519"

        fun install() {
            Security.addProvider(Ed25519Verification())
        }
    }
}

private class Ed25519Verifier : SignatureSpi() {
    private var verify: Ed25519Verify? = null
    private val signed = ByteArrayOutputStream()

    override fun engineInitVerify(publicKey: PublicKey?) {
        val encoded = publicKey?.encoded
        if (
            encoded == null ||
                encoded.size != keyPrefix.size + Ed25519Verify.PUBLIC_KEY_LEN ||
                !encoded.copyOf(keyPrefix.size).contentEquals(keyPrefix)
        ) {
            throw InvalidKeyException("Not an X.509 encoded Ed25519 public key")
        }
        verify = Ed25519Verify(encoded.copyOfRange(keyPrefix.size, encoded.size))
        signed.reset()
    }

    override fun engineInitSign(privateKey: PrivateKey?) =
        throw InvalidKeyException("This provider only verifies")

    override fun engineUpdate(b: Byte) = signed.write(b.toInt())

    override fun engineUpdate(b: ByteArray, off: Int, len: Int) = signed.write(b, off, len)

    override fun engineSign(): ByteArray = throw SignatureException("This provider only verifies")

    override fun engineVerify(sigBytes: ByteArray): Boolean {
        val data = signed.toByteArray()
        signed.reset()
        return try {
            checkNotNull(verify).verify(sigBytes, data)
            true
        } catch (_: GeneralSecurityException) {
            false
        }
    }

    @Deprecated("Deprecated in Java")
    override fun engineSetParameter(param: String?, value: Any?) =
        throw InvalidParameterException("No parameters")

    @Deprecated("Deprecated in Java")
    override fun engineGetParameter(param: String?): Any? =
        throw InvalidParameterException("No parameters")
}
