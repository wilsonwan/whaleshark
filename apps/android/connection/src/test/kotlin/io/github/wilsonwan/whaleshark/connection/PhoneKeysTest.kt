package io.github.wilsonwan.whaleshark.connection

import com.google.crypto.tink.subtle.Ed25519Sign
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermission
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhoneKeysTest {
    @get:Rule val temporary = TemporaryFolder()

    private val folder: File by lazy { temporary.newFolder("keys") }
    private val sealer = SoftwareSealer()
    private val publicFile
        get() = folder.resolve("phone-key.pub")

    private val sealedFile
        get() = folder.resolve("phone-key.sealed")

    private fun keys(sealer: KeySealer = this.sealer, model: String = "Pixel 9") =
        PhoneKeys(folder, sealer, model)

    private fun snapshot() =
        folder.listFiles()!!.sortedBy { it.name }.associate { it.name to it.readBytes().toList() }

    private fun seedOf(): ByteArray = sealer.open(sealedFile.readBytes())

    private fun verifies(publicKey: ByteArray, data: ByteArray, signature: ByteArray): Boolean {
        val spec =
            X509EncodedKeySpec(
                byteArrayOf(
                    0x30,
                    0x2a,
                    0x30,
                    0x05,
                    0x06,
                    0x03,
                    0x2b,
                    0x65,
                    0x70,
                    0x03,
                    0x21,
                    0x00,
                ) + publicKey
            )
        val verifier = Signature.getInstance("Ed25519")
        verifier.initVerify(KeyFactory.getInstance("Ed25519").generatePublic(spec))
        verifier.update(data)
        return verifier.verify(signature)
    }

    private fun assertNoSeed(seed: ByteArray, text: String) {
        val base64 = Base64.getEncoder().encodeToString(seed)
        val urlBase64 = Base64.getUrlEncoder().withoutPadding().encodeToString(seed)
        val hex = seed.joinToString("") { "%02x".format(it) }
        for (form in listOf(base64, base64.trimEnd('='), urlBase64, hex, hex.uppercase())) {
            assertFalse("holds $form", text.contains(form))
        }
    }

    private fun containsBytes(haystack: ByteArray, needle: ByteArray) =
        (0..haystack.size - needle.size).any { start ->
            needle.indices.all { haystack[start + it] == needle[it] }
        }

    private class FailingSealer(
        private val sealing: Boolean = false,
        private val opening: Boolean = false,
        private val discarding: Boolean = false,
    ) : KeySealer {
        override fun seal(plain: ByteArray) =
            if (sealing) throw IllegalStateException("seal failed") else plain.copyOf()

        override fun open(sealed: ByteArray) =
            if (opening) throw IllegalStateException("open failed") else sealed.copyOf()

        override fun discard() {
            if (discarding) throw IllegalStateException("discard failed")
        }
    }

    @Test
    fun nothingIsMadeUntilItIsAsked() {
        assertEquals(PhoneKeyState.None, keys().read())
        assertEquals(emptyList<File>(), folder.listFiles()!!.toList())
    }

    @Test
    fun aKeyIsMadeOnceAndReadBack() {
        val made = keys().getOrMake()
        assertEquals(made, keys().getOrMake())
        assertEquals(PhoneKeyState.Present(made), keys().read())
        assertEquals(made, PhoneKeys(folder, sealer, "Other").getOrMake())
        assertEquals(0, sealer.discards)
        assertEquals(setOf("phone-key.pub", "phone-key.sealed"), folder.list()!!.toSet())
    }

    @Test
    fun twoInstallationsMakeDifferentKeys() {
        val other = temporary.newFolder("other")
        assertNotEquals(
            keys().getOrMake(),
            PhoneKeys(other, SoftwareSealer(), "Pixel 9").getOrMake(),
        )
    }

    @Test
    fun theKeyIsMadeOnceWhenManyThreadsAskAtTheSameTime() {
        val keys = keys()
        val pool = Executors.newFixedThreadPool(8)
        try {
            val results = pool.invokeAll(List(8) { Callable { keys.getOrMake() } }).map { it.get() }
            assertEquals(1, results.toSet().size)
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun theOpenSshLineHasTheExpectedForm() {
        val key = keys().getOrMake()
        val (type, base64, comment) = key.openSshLine.split(' ')
        assertEquals("ssh-ed25519", type)
        assertEquals("whaleshark-Pixel-9", comment)
        val blob = Base64.getDecoder().decode(base64)
        assertArrayEquals(
            byteArrayOf(0, 0, 0, 11) +
                "ssh-ed25519".toByteArray() +
                byteArrayOf(0, 0, 0, 32) +
                key.publicKey,
            blob,
        )
        assertArrayEquals(blob, key.blob)
        assertArrayEquals(key.publicKey, publicFile.readBytes())
    }

    @Test
    fun theCommentIsLimitedToTheAllowedCharactersAnd64Characters() {
        val publicKey = ByteArray(32) { it.toByte() }
        assertEquals(
            "whaleshark-a-b-c.d_e-f",
            PhoneKey(publicKey, "a b/c.d_e\nf").openSshLine.substringAfterLast(' '),
        )
        assertEquals(
            "whaleshark------",
            PhoneKey(publicKey, "é😀 /é").openSshLine.substringAfterLast(' '),
        )
        val long = PhoneKey(publicKey, "m".repeat(100)).openSshLine.substringAfterLast(' ')
        assertEquals("whaleshark-" + "m".repeat(53), long)
        assertEquals(64, long.length)
        assertEquals("whaleshark", PhoneKey(publicKey).openSshLine.substringAfterLast(' '))
    }

    @Test
    fun theFingerprintMatchesAnIndependentComputation() {
        val key = keys().getOrMake()
        val blob = Base64.getDecoder().decode(key.openSshLine.split(' ')[1])
        val digest = MessageDigest.getInstance("SHA-256").digest(blob)
        assertEquals(
            "SHA256:" + Base64.getEncoder().encodeToString(digest).trimEnd('='),
            key.fingerprint,
        )
    }

    @Test
    fun theFingerprintMatchesWhatSshKeygenPrintsForTheSameKey() {
        val key = PhoneKey(ByteArray(32) { it.toByte() }, "test")
        assertEquals(
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f whaleshark-test",
            key.openSshLine,
        )
        assertEquals("SHA256:ZkAslGjFiUHdGf/WUL8rQvkib4PTvQatUV0OUQSncCA", key.fingerprint)
    }

    @Test
    fun aPublicKeyOfTheWrongSizeIsRefused() {
        thrown<IllegalArgumentException> { PhoneKey(ByteArray(31)) }
        thrown<IllegalArgumentException> { PhoneKey(ByteArray(33)) }
    }

    @Test
    fun theToStringShowsOnlyTheFingerprint() {
        val key = keys().getOrMake()
        assertEquals("PhoneKey(${key.fingerprint})", key.toString())
        assertEquals(
            "PhoneKey(${key.fingerprint})",
            PhoneKeyState.Present(key).let { (it.key).toString() },
        )
    }

    @Test
    fun thePublicHalfWithoutThePrivateHalfIsNoKey() {
        val made = keys().getOrMake()
        sealedFile.delete()
        assertEquals(PhoneKeyState.None, keys().read())
        val replacement = keys().getOrMake()
        assertNotEquals(made, replacement)
        assertEquals(PhoneKeyState.Present(replacement), keys().read())
        assertArrayEquals(replacement.publicKey, publicFile.readBytes())
    }

    @Test
    fun thePrivateHalfWithoutThePublicHalfIsUnreadableAndNothingIsOverwritten() {
        keys().getOrMake()
        publicFile.delete()
        val before = snapshot()
        assertEquals(PhoneKeyState.Unreadable, keys().read())
        thrown<KeyUnreadableException> { keys().getOrMake() }
        assertEquals(before, snapshot())
    }

    @Test
    fun aDamagedSealedFileIsUnreadableAndNothingIsOverwritten() {
        keys().getOrMake()
        val damaged =
            listOf(
                sealedFile.readBytes().also { it[20] = (it[20] + 1).toByte() },
                sealedFile.readBytes().copyOf(30),
                ByteArray(0),
                ByteArray(1025) { 1 },
                ByteArray(60) { 7 },
            )
        for (bytes in damaged) {
            sealedFile.writeBytes(bytes)
            val before = snapshot()
            assertEquals(PhoneKeyState.Unreadable, keys().read())
            thrown<KeyUnreadableException> { keys().getOrMake() }
            thrown<KeyUnreadableException> { keys().sign(byteArrayOf(1)) }
            assertEquals(before, snapshot())
        }
    }

    @Test
    fun aDamagedPublicFileIsUnreadableAndNothingIsOverwritten() {
        keys().getOrMake()
        val other = temporary.newFolder("other")
        val otherKey = PhoneKeys(other, SoftwareSealer(), "x").getOrMake()
        val damaged =
            listOf(
                publicFile.readBytes().copyOf(31),
                publicFile.readBytes() + 0,
                ByteArray(0),
                otherKey.publicKey,
            )
        for (bytes in damaged) {
            publicFile.writeBytes(bytes)
            val before = snapshot()
            assertEquals(PhoneKeyState.Unreadable, keys().read())
            thrown<KeyUnreadableException> { keys().getOrMake() }
            thrown<KeyUnreadableException> { keys().sign(byteArrayOf(1)) }
            assertEquals(before, snapshot())
        }
    }

    @Test
    fun aKeyFileThatIsAFolderIsUnreadable() {
        keys().getOrMake()
        sealedFile.delete()
        assertTrue(sealedFile.mkdir())
        assertEquals(PhoneKeyState.Unreadable, keys().read())
    }

    @Test
    fun aGoneKeystoreKeyIsUnreadableAndNothingIsOverwritten() {
        keys().getOrMake()
        val before = snapshot()
        val gone = keys(SoftwareSealer())
        assertEquals(PhoneKeyState.Unreadable, gone.read())
        thrown<KeyUnreadableException> { gone.getOrMake() }
        assertEquals(before, snapshot())
    }

    @Test
    fun aFailingSealerIsUnreadableAndNothingIsOverwritten() {
        keys().getOrMake()
        val before = snapshot()
        val failing = keys(FailingSealer(opening = true))
        assertEquals(PhoneKeyState.Unreadable, failing.read())
        thrown<KeyUnreadableException> { failing.getOrMake() }
        thrown<KeyUnreadableException> { failing.sign(byteArrayOf(1)) }
        assertEquals(before, snapshot())
    }

    @Test
    fun aSealerThatCannotSealMakesNoFiles() {
        thrown<KeyUnreadableException> {
            keys(FailingSealer(sealing = true)).getOrMake()
        }
        assertEquals(emptyList<File>(), folder.listFiles()!!.toList())
    }

    @Test
    fun aSealerThatReturnsNothingOrMoreThan1024BytesMakesNoFiles() {
        for (size in listOf(0, 1025)) {
            thrown<KeyUnreadableException> { keys(PaddingSealer(size)).getOrMake() }
            assertEquals(emptyList<File>(), folder.listFiles()!!.toList())
        }
    }

    @Test
    fun aSealedFileOf1024BytesIsReadAndOneOf1025IsNot() {
        val padding = PaddingSealer(1024)
        val key = keys(padding).getOrMake()
        assertEquals(1024, sealedFile.length())
        assertEquals(PhoneKeyState.Present(key), keys(padding).read())
        sealedFile.appendBytes(byteArrayOf(0))
        assertEquals(PhoneKeyState.Unreadable, keys(padding).read())
    }

    private inner class PaddingSealer(private val size: Int) : KeySealer {
        override fun seal(plain: ByteArray) = sealer.seal(plain).copyOf(size)

        override fun open(sealed: ByteArray) = sealer.open(sealed.copyOf(60))

        override fun discard() = sealer.discard()
    }

    @Test
    fun aSealerThatReturnsASeedOfTheWrongSizeIsUnreadable() {
        keys().getOrMake()
        val wrong =
            object : KeySealer {
                override fun seal(plain: ByteArray) = plain

                override fun open(sealed: ByteArray) = ByteArray(31)

                override fun discard() {}
            }
        assertEquals(PhoneKeyState.Unreadable, keys(wrong).read())
    }

    @Test
    fun makingANewKeyReplacesBothFilesAndDiscardsTheOldSealingKey() {
        val old = keys().getOrMake()
        val oldSealed = sealedFile.readBytes()
        val new = keys().makeNew()
        assertEquals(1, sealer.discards)
        assertNotEquals(old, new)
        assertArrayEquals(new.publicKey, publicFile.readBytes())
        assertFalse(oldSealed.contentEquals(sealedFile.readBytes()))
        assertEquals(PhoneKeyState.Present(new), keys().read())
        assertEquals(setOf("phone-key.pub", "phone-key.sealed"), folder.list()!!.toSet())
    }

    @Test
    fun makingANewKeyRepairsAnUnreadableKey() {
        keys().getOrMake()
        sealedFile.writeBytes(ByteArray(60))
        val new = keys().makeNew()
        assertEquals(PhoneKeyState.Present(new), keys().read())
        assertEquals(new, keys().getOrMake())
    }

    @Test
    fun theOldSealedFileOpensNoMoreAfterANewKey() {
        keys().getOrMake()
        val oldSealed = sealedFile.readBytes()
        keys().makeNew()
        thrown<Exception> { sealer.open(oldSealed) }
    }

    @Test
    fun theOldPrivateHalfIsRemovedBeforeTheNewOneIsSealed() {
        keys().getOrMake()
        val observing =
            object : KeySealer {
                var sealedFileExisted: Boolean? = null

                override fun seal(plain: ByteArray): ByteArray {
                    sealedFileExisted = sealedFile.exists()
                    return sealer.seal(plain)
                }

                override fun open(sealed: ByteArray) = sealer.open(sealed)

                override fun discard() = sealer.discard()
            }
        keys(observing).makeNew()
        assertEquals(false, observing.sealedFileExisted)
    }

    @Test
    fun thePublicHalfIsWrittenFirstAndNoTemporaryFileRemainsWhenTheSecondWriteFails() {
        sealedFile.mkdirs()
        sealedFile.resolve("blocker").writeText("x")
        thrown<IOException> { keys().makeNew() }
        assertEquals(32, publicFile.length())
        assertEquals(setOf("phone-key.pub", "phone-key.sealed"), folder.list()!!.toSet())
    }

    @Test
    fun aSealerThatCannotDiscardLeavesTheFilesAsTheyWere() {
        keys().getOrMake()
        val before = snapshot()
        thrown<KeyUnreadableException> {
            keys(FailingSealer(discarding = true)).makeNew()
        }
        assertEquals(before, snapshot())
    }

    @Test
    fun theFilesAreMode0600AndNoTemporaryFileRemains() {
        keys().getOrMake()
        keys().makeNew()
        val expected = setOf(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE)
        assertEquals(2, folder.listFiles()!!.size)
        for (file in folder.listFiles()!!) {
            assertEquals(file.name, expected, Files.getPosixFilePermissions(file.toPath()))
        }
    }

    @Test
    fun signaturesVerifyWithAnIndependentEd25519Verifier() {
        val keys = keys()
        val key = keys.getOrMake()
        for (data in
            listOf(ByteArray(0), byteArrayOf(1, 2, 3), ByteArray(5000) { (it * 7).toByte() })) {
            val signature = keys.sign(data)
            assertEquals(64, signature.size)
            assertTrue(verifies(key.publicKey, data, signature))
            assertFalse(verifies(key.publicKey, data + 0, signature))
        }
    }

    @Test
    fun aSignatureIsNotValidForAnotherKey() {
        val keys = keys()
        keys.getOrMake()
        val other = PhoneKeys(temporary.newFolder("other"), SoftwareSealer(), "x").getOrMake()
        assertFalse(verifies(other.publicKey, byteArrayOf(1), keys.sign(byteArrayOf(1))))
    }

    @Test
    fun aNewKeySignsWithTheNewKey() {
        val keys = keys()
        val old = keys.getOrMake()
        val new = keys.makeNew()
        val signature = keys.sign(byteArrayOf(9))
        assertTrue(verifies(new.publicKey, byteArrayOf(9), signature))
        assertFalse(verifies(old.publicKey, byteArrayOf(9), signature))
    }

    @Test
    fun signingWithNoKeyIsUnreadable() {
        thrown<KeyUnreadableException> { keys().sign(byteArrayOf(1)) }
        assertEquals(emptyList<File>(), folder.listFiles()!!.toList())
    }

    @Test
    fun theSeedIsNotInAnyFileWrittenInTheClear() {
        keys().getOrMake()
        val seed = seedOf()
        assertEquals(32, seed.size)
        for (file in folder.listFiles()!!) {
            assertFalse(file.name, containsBytes(file.readBytes(), seed))
            assertNoSeed(seed, file.readBytes().toString(Charsets.ISO_8859_1))
        }
    }

    @Test
    fun theSeedIsNotInAnExceptionMessageOrToString() {
        val keys = keys()
        val key = keys.getOrMake()
        val seed = seedOf()
        val texts =
            mutableListOf(key.toString(), key.openSshLine, PhoneKeyState.Present(key).toString())
        val leaking =
            object : KeySealer {
                override fun seal(plain: ByteArray) = sealer.seal(plain)

                override fun open(sealed: ByteArray) =
                    sealer.open(sealed).also { it[0] = (it[0] + 1).toByte() }

                override fun discard() = sealer.discard()
            }
        val mismatch = keys(leaking)
        for (action in
            listOf<() -> Unit>({ mismatch.sign(byteArrayOf(1)) }, { mismatch.getOrMake() })) {
            val failure = thrown<KeyUnreadableException> { action() }
            texts += listOf(failure.message.orEmpty(), failure.toString())
        }
        for (text in texts) assertNoSeed(seed, text)
    }

    @Test
    fun theSeedArraysAreClearedAfterTheirUse() {
        val handed = mutableListOf<ByteArray>()
        val recording =
            object : KeySealer {
                override fun seal(plain: ByteArray): ByteArray {
                    handed += plain
                    return sealer.seal(plain)
                }

                override fun open(sealed: ByteArray): ByteArray =
                    sealer.open(sealed).also { handed += it }

                override fun discard() = sealer.discard()
            }
        val keys = keys(recording)
        keys.getOrMake()
        keys.read()
        keys.sign(byteArrayOf(1))
        keys.makeNew()
        assertEquals(4, handed.size)
        for (array in handed) assertArrayEquals(ByteArray(32), array)
    }

    @Test
    fun theSeedArrayIsClearedWhenTheStoredKeyDoesNotMatch() {
        keys().getOrMake()
        val handed = mutableListOf<ByteArray>()
        val recording =
            object : KeySealer {
                override fun seal(plain: ByteArray) = sealer.seal(plain)

                override fun open(sealed: ByteArray): ByteArray =
                    sealer.open(sealed).also { handed += it }

                override fun discard() = sealer.discard()
            }
        publicFile.writeBytes(
            PhoneKeys(temporary.newFolder("other"), SoftwareSealer(), "x").getOrMake().publicKey
        )
        assertEquals(PhoneKeyState.Unreadable, keys(recording).read())
        assertEquals(1, handed.size)
        assertArrayEquals(ByteArray(32), handed.single())
    }

    @Test
    fun theGeneratedSeedIsTheOneSealedAndItsArrayIsCleared() {
        val arrays = mutableListOf<ByteArray>()
        val seeds = mutableListOf<ByteArray>()
        val random =
            object : SecureRandom() {
                override fun nextBytes(bytes: ByteArray) {
                    super.nextBytes(bytes)
                    arrays += bytes
                    seeds += bytes.copyOf()
                }
            }
        val keys = PhoneKeys(folder, sealer, "Pixel 9", random)
        keys.getOrMake()
        assertArrayEquals(seeds.single(), seedOf())
        keys.makeNew()
        assertArrayEquals(seeds.last(), seedOf())
        assertEquals(2, arrays.size)
        for (array in arrays) assertArrayEquals(ByteArray(32), array)
        thrown<KeyUnreadableException> {
            PhoneKeys(folder, FailingSealer(sealing = true), "Pixel 9", random).makeNew()
        }
        assertArrayEquals(ByteArray(32), arrays.last())
    }

    @Test
    fun clearingTheSeedClearsItInTinksKeyPairToo() {
        val seed = ByteArray(32) { 7 }
        val pair = Ed25519Sign.KeyPair.newKeyPairFromSeed(seed)
        seed.fill(0)
        assertArrayEquals(ByteArray(32), pair.privateKey)
    }
}
