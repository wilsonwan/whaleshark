package io.github.wilsonwan.whaleshark.connection

import java.security.InvalidKeyException
import java.security.KeyPairGenerator
import java.security.PublicKey
import java.security.Security
import java.security.Signature
import java.security.SignatureException
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class Ed25519VerificationTest {
    private val pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
    private val data = "the exchange hash".toByteArray()
    private val signature =
        Signature.getInstance("Ed25519").run {
            initSign(pair.private)
            update(data)
            sign()
        }
    private val provider = Ed25519Verification()

    private fun verifier(key: PublicKey = pair.public) =
        Signature.getInstance("Ed25519", provider).apply { initVerify(key) }

    @Test
    fun aGoodSignatureIsAccepted() {
        val verifier = verifier()
        verifier.update(data, 0, 4)
        verifier.update(data[4])
        verifier.update(data, 5, data.size - 5)
        assertTrue(verifier.verify(signature))
        verifier.update(data)
        assertTrue(verifier.verify(signature))
    }

    @Test
    fun anotherMessageKeyOrSignatureIsRefused() {
        assertFalse(verifier().apply { update(data + 1) }.verify(signature))
        val another = KeyPairGenerator.getInstance("Ed25519").generateKeyPair().public
        assertFalse(verifier(another).apply { update(data) }.verify(signature))
        assertFalse(verifier().apply { update(data) }.verify(signature.copyOf(63)))
        val changed = signature.copyOf().also { it[0] = (it[0] + 1).toByte() }
        assertFalse(verifier().apply { update(data) }.verify(changed))
    }

    @Test
    fun onlyEd25519KeysAreTaken() {
        val x25519 = KeyPairGenerator.getInstance("X25519").generateKeyPair().public
        val rsa = KeyPairGenerator.getInstance("RSA").generateKeyPair().public
        for (key in listOf(x25519, rsa)) {
            assertThrows(InvalidKeyException::class.java) { verifier(key) }
        }
    }

    @Test
    fun itDoesNotSign() {
        assertThrows(InvalidKeyException::class.java) {
            Signature.getInstance("Ed25519", provider).initSign(pair.private)
        }
        assertThrows(SignatureException::class.java) {
            Signature.getInstance("Ed25519", provider).sign()
        }
    }

    @Test
    fun theSshClientAddsItOnceAfterThePlatformsOwn() {
        SshlibClient()
        SshlibClient()
        val names = Security.getProviders().map { it.name }
        assertTrue(names.count { it == Ed25519Verification.NAME } == 1)
        assertTrue(names.first() != Ed25519Verification.NAME)
    }
}
