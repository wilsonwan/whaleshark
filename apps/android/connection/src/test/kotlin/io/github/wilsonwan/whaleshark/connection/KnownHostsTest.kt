package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermission
import java.util.Base64
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class KnownHostsTest {
    @get:Rule val temporary = TemporaryFolder()

    private val folder: File by lazy { temporary.newFolder("hosts") }
    private val file
        get() = folder.resolve("known-hosts.json")

    private val bad
        get() = folder.resolve("known-hosts.json.bad")

    private val address = Address("box.lan", 22)
    private val key = HostKey("ssh-ed25519", ByteArray(51) { it.toByte() })
    private val other = HostKey("ssh-ed25519", ByteArray(51) { (it + 1).toByte() })

    private fun hosts() = KnownHosts(folder)

    private fun fileText() = file.readText()

    private fun assertSetAside(text: ByteArray) {
        assertNull(hosts().find("c", address))
        assertFalse(file.exists())
        assertArrayEquals(text, bad.readBytes())
    }

    @Test
    fun theKeysOfAComputerOutliveItsConnection() {
        hosts().trust("c", address, key)
        hosts().remember("kiln", mapOf(address to key, Address("kiln.example", 22) to other))
        hosts().forget("c", address)
        assertEquals(setOf(key, other), hosts().remembered("kiln"))
        assertEquals(emptySet<HostKey>(), hosts().remembered("lamp"))
        assertNull(hosts().find("kiln", address))
        hosts().remember("kiln", mapOf(address to other))
        assertEquals(setOf(other), hosts().remembered("kiln"))
        hosts().remember("kiln", emptyMap())
        assertEquals(setOf(other), hosts().remembered("kiln"))
    }

    @Test
    fun theComputersRememberedLongestAgoGoFirst() {
        val hosts = hosts()
        hosts.trust("c", address, key)
        for (number in 1..64) hosts.remember("$number", mapOf(address to key))
        hosts.remember("1", mapOf(address to other))
        hosts.remember("65", mapOf(address to key))
        assertEquals(emptySet<HostKey>(), hosts.remembered("2"))
        assertEquals(setOf(other), hosts.remembered("1"))
        assertEquals(setOf(key), hosts.remembered("3"))
        assertEquals(key, hosts.find("c", address))
    }

    @Test
    fun anUnknownAddressHasNoKey() {
        assertNull(hosts().find("c", address))
        assertFalse(file.exists())
    }

    @Test
    fun aTrustedKeyIsFoundAgainByANewStore() {
        hosts().trust("c", address, key)
        assertEquals(key, hosts().find("c", address))
        assertNull(hosts().find("c", Address("box.lan", 2222)))
        assertNull(hosts().find("c", Address("other.lan", 22)))
    }

    @Test
    fun keysAreKeptPerConnectionAndAddress() {
        val hosts = hosts()
        val second = Address("100.64.0.9", 22)
        hosts.trust("c1", address, key)
        hosts.trust("c1", second, other)
        hosts.trust("c2", address, other)
        assertEquals(key, hosts.find("c1", address))
        assertEquals(other, hosts.find("c1", second))
        assertEquals(other, hosts.find("c2", address))
        assertNull(hosts.find("c2", second))
        assertNull(hosts.find("c3", address))
    }

    @Test
    fun trustingReplacesTheKeyOfThatAddress() {
        val hosts = hosts()
        hosts.trust("c", address, key)
        hosts.trust("c", address, other)
        assertEquals(other, hosts().find("c", address))
    }

    @Test
    fun forgettingRemovesOnlyThatConnectionsAddress() {
        val hosts = hosts()
        val second = Address("100.64.0.9", 22)
        hosts.trust("c1", address, key)
        hosts.trust("c1", second, key)
        hosts.trust("c2", address, key)
        hosts.forget("c1", address)
        assertNull(hosts().find("c1", address))
        assertEquals(key, hosts().find("c1", second))
        assertEquals(key, hosts().find("c2", address))
        hosts.forget("c1", second)
        assertFalse(
            "c1" in Json.parseToJsonElement(fileText()).jsonObject["connections"]!!.jsonObject
        )
    }

    @Test
    fun forgettingWhatIsNotKnownChangesNothing() {
        hosts().forget("c", address)
        assertFalse(file.exists())
        hosts().trust("c", address, key)
        val before = fileText()
        hosts().forget("c", Address("other.lan", 22))
        hosts().forget("other", address)
        assertEquals(before, fileText())
    }

    @Test
    fun theHostIsMatchedWithoutRegardToCase() {
        hosts().trust("c", Address("Box.LAN", 22), key)
        assertEquals(key, hosts().find("c", Address("box.lan", 22)))
    }

    @Test
    fun anIpv6AddressIsKeptUnderItsBracketedForm() {
        val v6 = Address("fd7a:115c:a1e0::1", 22)
        hosts().trust("c", v6, key)
        assertEquals(key, hosts().find("c", v6))
        assertTrue(fileText().contains("\"[fd7a:115c:a1e0::1]:22\""))
    }

    @Test
    fun theFileHasTheDocumentedShape() {
        hosts().trust("c", address, key)
        val expected =
            Json.parseToJsonElement(
                """{"version":1,"connections":{"c":{"box.lan:22":{"type":"ssh-ed25519","key":"${Base64.getEncoder().encodeToString(key.blob)}"}}}}"""
            )
        assertEquals(expected, Json.parseToJsonElement(fileText()))
    }

    @Test
    fun theFileIsMode0600AndNoTemporaryFileRemains() {
        hosts().trust("c", address, key)
        hosts().trust("c", Address("other.lan", 22), key)
        assertEquals(listOf("known-hosts.json"), folder.list()!!.toList())
        assertEquals(
            setOf(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE),
            Files.getPosixFilePermissions(file.toPath()),
        )
    }

    @Test
    fun anIdOfTheWrongLengthIsRefused() {
        thrown<IllegalArgumentException> { hosts().trust("", address, key) }
        thrown<IllegalArgumentException> { hosts().trust("i".repeat(129), address, key) }
        assertFalse(file.exists())
    }

    @Test
    fun theFingerprintHasTheSha256Form() {
        assertTrue(key.fingerprint.matches(Regex("SHA256:[A-Za-z0-9+/]{43}")))
        assertNotEquals(key.fingerprint, other.fingerprint)
    }

    @Test
    fun aKeyIsEqualByTypeAndBytes() {
        assertEquals(key, HostKey("ssh-ed25519", key.blob))
        assertEquals(key.hashCode(), HostKey("ssh-ed25519", key.blob).hashCode())
        assertNotEquals(key, other)
        assertNotEquals(key, HostKey("ssh-rsa", key.blob))
    }

    @Test
    fun aFileOf256KiBIsReadAndOneByteMoreIsSetAside() {
        hosts().trust("c", address, key)
        val padded = (fileText() + " ".repeat(262_144 - fileText().length)).toByteArray()
        assertEquals(262_144, padded.size)
        file.writeBytes(padded)
        assertEquals(key, hosts().find("c", address))
        assertFalse(bad.exists())

        val over = padded + " ".toByteArray()
        file.writeBytes(over)
        assertSetAside(over)
    }

    @Test
    fun aTrustThatWouldPassTheBoundIsRefusedAndKeepsTheFileAsItWas() {
        val big = HostKey("ssh-rsa", ByteArray(8192) { it.toByte() })
        val hosts = hosts()
        var count = 0
        while (true) {
            val before = if (file.exists()) fileText() else ""
            try {
                hosts.trust("c$count", address, big)
            } catch (_: IOException) {
                assertEquals(before, fileText())
                break
            }
            count++
            assertTrue(count < 100)
        }
        assertTrue(count > 10)
        assertTrue(file.length() <= 262_144)
        assertEquals(big, hosts().find("c0", address))
        assertFalse(bad.exists())
    }

    @Test
    fun aDamagedFileIsSetAsideAndTheStoreStartsEmpty() {
        val damaged =
            listOf(
                    "not json",
                    "",
                    "[]",
                    """{"version":2,"connections":{}}""",
                    """{"connections":{}}""",
                    """{"version":1}""",
                    """{"version":"1","connections":{}}""",
                    """{"version":1,"connections":[]}""",
                    """{"version":1,"connections":{"c":[]}}""",
                    """{"version":1,"connections":{"c":{"a:22":"x"}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"ssh-ed25519"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"key":"AAAA"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"","key":"AAAA"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"ssh-ed25519","key":""}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"ssh-ed25519","key":"not base64!"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":1,"key":"AAAA"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"ssh-ed25519","key":1}}}}""",
                    """{"version":1,"connections":{"":{}}}""",
                    """{"version":1,"connections":{"${"i".repeat(129)}":{}}}""",
                    """{"version":1,"connections":{"c":{"":{"type":"t","key":"AAAA"}}}}""",
                    """{"version":1,"connections":{"c":{"${"a".repeat(513)}":{"type":"t","key":"AAAA"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"${"t".repeat(65)}","key":"AAAA"}}}}""",
                    """{"version":1,"connections":{"c":{"a:22":{"type":"t","key":"${Base64.getEncoder().encodeToString(ByteArray(8193))}"}}}}""",
                )
                .map { it.toByteArray() } +
                listOf(byteArrayOf(0xff.toByte(), 0xfe.toByte(), 0x7b, 0x7d))
        for (text in damaged) {
            file.writeBytes(text)
            bad.delete()
            assertSetAside(text)
        }
    }

    @Test
    fun aKeyOf8192BytesAndATypeOf64CharactersAreRead() {
        val limit = HostKey("t".repeat(64), ByteArray(8192) { it.toByte() })
        hosts().trust("c", address, limit)
        assertEquals(limit, hosts().find("c", address))
        assertFalse(bad.exists())
    }

    @Test
    fun anIdOf128CharactersIsKept() {
        val id = "i".repeat(128)
        hosts().trust(id, address, key)
        assertEquals(key, hosts().find(id, address))
        assertFalse(bad.exists())
    }

    @Test
    fun trustingAfterADamagedFileWritesAFreshFileAndKeepsOneBadCopy() {
        file.writeText("first damage")
        hosts().trust("c", address, key)
        assertEquals("first damage", bad.readText())
        assertEquals(key, hosts().find("c", address))

        file.writeText("second damage")
        assertNull(hosts().find("c", address))
        assertEquals("second damage", bad.readText())
        assertEquals(setOf("known-hosts.json.bad"), folder.list()!!.toSet())
    }

    @Test
    fun aFolderInPlaceOfTheFileIsSetAside() {
        assertTrue(file.mkdir())
        assertNull(hosts().find("c", address))
        assertTrue(bad.isDirectory)
    }

    @Test
    fun anUnreadableFileIsNotReplacedByTheRead() {
        hosts().trust("c", address, key)
        val before = fileText()
        assertEquals(key, hosts().find("c", address))
        assertEquals(before, fileText())
        assertTrue(JsonObject(emptyMap()).isEmpty())
        assertEquals(JsonPrimitive(1), Json.parseToJsonElement(before).jsonObject["version"])
    }

    @Test
    fun ofManyFirstUsesAtOnceOneKeyIsTrusted() {
        val hosts = hosts()
        val pool = Executors.newFixedThreadPool(8)
        try {
            val offered = List(64) { HostKey("ssh-ed25519", byteArrayOf(it.toByte())) }
            val known =
                pool
                    .invokeAll(offered.map { Callable { hosts.trustIfUnknown("c", address, it) } })
                    .map { it.get() }
            assertEquals(1, known.toSet().size)
            assertEquals(known.first(), hosts.find("c", address))
        } finally {
            pool.shutdownNow()
        }
    }
}
