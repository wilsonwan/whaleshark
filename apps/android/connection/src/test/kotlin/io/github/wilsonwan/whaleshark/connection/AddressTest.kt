package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertEquals
import org.junit.Test

class AddressTest {
    private fun invalidHost(host: String) {
        thrown<IllegalArgumentException> { Address(host, 22) }
    }

    private fun invalidPort(port: Int) {
        thrown<IllegalArgumentException> { Address("box", port) }
    }

    @Test
    fun aHostAndPortReadAsHostColonPort() {
        assertEquals("box.lan:22", Address("box.lan", 22).toString())
        assertEquals("100.64.0.1:2222", Address("100.64.0.1", 2222).toString())
    }

    @Test
    fun anIpv6LiteralIsBracketed() {
        assertEquals("[fd7a:115c:a1e0::1]:22", Address("fd7a:115c:a1e0::1", 22).toString())
    }

    @Test
    fun aHostOf253BytesIsAllowedAndOf254IsNot() {
        Address("a".repeat(253), 22)
        invalidHost("a".repeat(254))
    }

    @Test
    fun aHostIsCountedInBytesNotCharacters() {
        Address("é".repeat(126) + "a", 22)
        invalidHost("é".repeat(127))
    }

    @Test fun anEmptyHostIsRefused() = invalidHost("")

    @Test
    fun whitespaceAndControlCharactersAreRefused() {
        for (host in
            listOf("a b", "a\tb", "a\nb", "a\u0000b", "a\u007fb", "a\u0085b", "a b", " a")) {
            invalidHost(host)
        }
    }

    @Test
    fun aHostStartingWithADashIsRefused() {
        invalidHost("-oProxyCommand=x")
        Address("a-b", 22)
    }

    @Test
    fun portsFrom1To65535AreAllowed() {
        Address("box", 1)
        Address("box", 65535)
        invalidPort(0)
        invalidPort(65536)
        invalidPort(-1)
    }
}
