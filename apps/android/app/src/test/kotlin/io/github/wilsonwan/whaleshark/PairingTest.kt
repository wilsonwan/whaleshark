package io.github.wilsonwan.whaleshark

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.OneTimeKey
import io.github.wilsonwan.whaleshark.connection.PhoneKey
import java.nio.ByteBuffer
import java.util.Base64
import org.junit.Assert.*
import org.junit.Test

internal const val PUBLIC = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB"
internal const val HEADER = "whaleshark-pair 1\nname studio\nuser sam\n"
internal const val EXAMPLE =
    HEADER +
        "addr 100.101.102.103 22 ssh-ed25519 $PUBLIC\naddr 192.168.1.20 22 ssh-ed25519 $PUBLIC\n"

class PairingTest {
    private fun invalid(text: String) =
        assertThrows(IllegalArgumentException::class.java) { parsePairing(text) }.message!!

    @Test
    fun publishedExample() {
        assertEquals(246, EXAMPLE.toByteArray().size)
        val result = parsePairing(EXAMPLE)
        val addresses = listOf(Address("100.101.102.103", 22), Address("192.168.1.20", 22))
        assertEquals("studio", result.form.name)
        assertEquals("sam", result.form.user)
        assertEquals(addresses, result.form.entry("id").addresses)
        assertEquals(addresses, result.pins.keys.toList())
        val key = HostKey("ssh-ed25519", PhoneKey(ByteArray(32) { 1 }).blob)
        assertEquals(listOf(key, key), result.pins.values.toList())
        assertEquals("studio", result.form.duplicate(listOf(result.form.entry("id")))?.name)
    }

    @Test
    fun aOneTimeKeyIsReadAndNeverRepeated() {
        val seed = Base64.getEncoder().withoutPadding().encodeToString(ByteArray(32) { 7 })
        assertNull(parsePairing(EXAMPLE).once)
        assertArrayEquals(
            OneTimeKey(ByteArray(32) { 7 }).publicKey,
            parsePairing(EXAMPLE + "once $seed\n").once?.publicKey,
        )
        for (line in
            listOf("once $seed\r", " once $seed", "once $seed\nonce $seed", "once ${seed}AA")) {
            val message = invalid("$EXAMPLE$line\n")
            assertFalse(message, seed.take(8) in message)
        }
        invalid(EXAMPLE + "once\n")
        invalid(EXAMPLE + "once ???\n")
    }

    private fun address(host: String, type: String = "ssh-ed25519", size: Int = 51): String {
        val blob = ByteBuffer.allocate(size).putInt(type.length).put(type.toByteArray()).array()
        return "addr $host 22 $type ${Base64.getEncoder().encodeToString(blob)}\n"
    }

    @Test
    fun addressAndKeyBounds() {
        for (type in
            listOf(
                "ssh-ed25519",
                "ecdsa-sha2-nistp256",
                "ecdsa-sha2-nistp384",
                "ecdsa-sha2-nistp521",
                "ssh-rsa",
            )) {
            val parsed = parsePairing(HEADER + address("[fe80::1]", type, 1024))
            assertEquals(type, parsed.pins.getValue(Address("fe80::1", 22)).type)
            invalid(HEADER + address("host", type, 1025))
        }
        val four = HEADER + (1..4).joinToString("") { address("host$it") }
        assertEquals(4, parsePairing(four).pins.size)
        invalid(four + address("fifth"))
        invalid(HEADER + address("host") + address("HOST"))
        invalid(HEADER + address("::1"))
        invalid(HEADER + address("a", "ssh-dsa"))
        invalid(EXAMPLE.replaceFirst("ssh-ed25519", "ssh-rsa"))
        invalid(EXAMPLE.replaceFirst(PUBLIC, "???"))
        invalid(EXAMPLE.replaceFirst(" 22 ", " 0 "))
    }

    @Test
    fun sizeAndSyntax() {
        val max = EXAMPLE + "x " + "é".repeat(899) + "\n"
        assertEquals(2047, max.toByteArray().size)
        parsePairing(max.replace("x ", "x y"))
        invalid(max.replace("x ", "x é"))
        assertEquals(NOT_PAIRING, invalid("https://example.com"))
        assertEquals(
            "This code is from a newer Whaleshark. Update the app.",
            invalid("whaleshark-pair 2\n"),
        )
        val reason = invalid(HEADER + "addr " + "a".repeat(100) + "\nuser x\n")
        assertTrue(reason.contains("line 4"))
        assertEquals(80, reason.substringAfter(": ").length)
        invalid(EXAMPLE.dropLast(1))
        invalid(EXAMPLE + "user sam\n")
        invalid(EXAMPLE + "name studio\n")
        invalid(EXAMPLE.replace("name studio\n", ""))
        invalid(EXAMPLE.replace("user sam\n", ""))
        invalid(HEADER)
    }

    @Test
    fun formLimitsAndFirstError() {
        val base = Form(" a ", "_a.b-0", listOf(Endpoint("[::1]")))
        assertEquals("a", base.entry("id").name)
        assertEquals(Address("::1", 22), base.entry("id").addresses.single())
        assertEquals("user", Form().error()?.field)
        val unnamed = base.copy(name = "", endpoints = listOf(Endpoint("h".repeat(65))))
        assertTrue(unnamed.valid)
        assertEquals("h".repeat(64), unnamed.entry("id").name)
        assertEquals("", Form(unnamed.entry("id")).name)
        assertEquals("a", Form(base.entry("id")).name)
        assertTrue(base.copy(name = "😀".repeat(64), user = "a".repeat(32)).valid)
        for (name in listOf(" ", "a\nb", "a".repeat(65))) assertFalse(base.copy(name = name).valid)
        for (user in listOf("0", "Root", "sam@example.com", "a".repeat(64))) assertTrue(
            base.copy(user = user).valid
        )
        for (user in listOf("", "a".repeat(65), "-x", "a b")) assertEquals(
            "user",
            base.copy(user = user).error()?.field,
        )
        fun issue(host: String, port: String = "22") =
            base.copy(endpoints = listOf(Endpoint(host, port))).error()?.field
        assertNull(issue("a".repeat(253), "65535"))
        assertNull(issue("_A.0-%", "1"))
        for (h in listOf("", "-a", "a b", "a".repeat(254), "[host]", "a@b")) assertEquals(
            "host0",
            issue(h),
        )
        for (p in listOf("", "-1", "0", "65536", "+1")) assertEquals("port0", issue("a", p))
        assertEquals(
            "host1",
            base.copy(endpoints = listOf(Endpoint("a"), Endpoint("A"))).error()?.field,
        )
        assertNull(base.copy(endpoints = List(4) { Endpoint("a$it") }).error())
        assertNotNull(base.copy(endpoints = List(5) { Endpoint("a$it") }).error())
        assertNotNull(base.copy(endpoints = emptyList()).error())
    }

    @Test
    fun anAddressWithAUserAndAPortIsTakenApart() {
        fun parts(text: String, user: String = "ann") =
            Form(user = user, endpoints = listOf(Endpoint(text))).apart().let {
                Triple(it.user, it.endpoints.single().host, it.endpoints.single().port)
            }
        assertEquals(Triple("sam", "work", "22"), parts("sam@work"))
        assertEquals(Triple("sam", "192.168.1.20", "2222"), parts(" sam@192.168.1.20:2222 "))
        assertEquals(Triple("ann", "work", "2222"), parts("work:2222"))
        assertEquals(Triple("sam", "fe80::1", "22"), parts("sam@fe80::1"))
        assertEquals(Triple("sam", "::1", "23"), parts("sam@[::1]:23"))
        assertEquals(Triple("sam", "fe80::", "22"), parts("sam@fe80::"))
        assertEquals(Triple("ann", "fe80::", "22"), parts("[fe80::]"))
        assertEquals(Triple("ann", "work", "22"), parts("work:"))
        assertEquals(Triple("ann", "work", "22"), parts("@work"))
        assertEquals(Triple("ann", "", "22"), parts(""))
    }

    @Test
    fun onlyUtf8ByteSegmentsAreAccepted() {
        val text = EXAMPLE.replace("studio", "étude")
        val latin1 = mapOf(EncodeHintType.CHARACTER_SET to "ISO-8859-1")
        val conflictingText = String(text.toByteArray(), Charsets.ISO_8859_1)
        for ((payload, hints) in
            listOf(text to emptyMap(), text to latin1, conflictingText to latin1)) {
            val matrix = QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, 600, 600, hints)
            val bytes = ByteArray(600 * 600) { if (matrix[it % 600, it / 600]) 0 else -1 }
            assertNull(decodeQr(bytes, 600, 600, 600))
        }
    }

    @Test
    fun generatedQrDecodesFromPaddedLuminance() {
        for (text in
            listOf(
                EXAMPLE,
                PhoneKey(ByteArray(32) { 2 }).openSshLine,
                EXAMPLE.replace("studio", "étude"),
            )) {
            val matrix =
                QRCodeWriter()
                    .encode(
                        text,
                        BarcodeFormat.QR_CODE,
                        600,
                        600,
                        mapOf(EncodeHintType.CHARACTER_SET to "UTF-8"),
                    )
            val bytes =
                ByteArray(608 * 600) { if (it % 608 < 600 && matrix[it % 608, it / 608]) 0 else -1 }
            assertEquals(text, decodeQr(bytes, 608, 600, 600))
            bytes.fill(0)
            assertNull(decodeQr(bytes, 608, 600, 600))
        }
    }
}
