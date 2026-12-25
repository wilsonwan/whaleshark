package io.github.wilsonwan.whaleshark.connection

import java.net.InetAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WaysTest {
    private fun accepts(host: String, own: Set<String> = emptySet()) =
        leadsElsewhere(Address(host, 22)) { own.map(InetAddress::getByName).toSet() }

    @Test
    fun aWayIsKnownByItsNetwork() {
        val kinds =
            mapOf(
                "192.168.1.20" to WayKind.Local,
                "10.1.2.3" to WayKind.Local,
                "172.31.0.9" to WayKind.Local,
                "fd00::20" to WayKind.Local,
                "bench.local" to WayKind.Local,
                "100.101.102.103" to WayKind.Tailscale,
                "fd7a:115c:a1e0::7" to WayKind.Tailscale,
                "bench.tail1234.ts.net" to WayKind.Tailscale,
                "203.0.113.9" to null,
                "bench.example.org" to null,
                "10.1" to null,
            )
        assertEquals(kinds, kinds.mapValues { (host) -> wayKind(host) })
    }

    @Test
    fun onlyAddressesOfPrivateNetworksAreUsed() {
        for (host in listOf("192.168.1.20", "10.1.2.3", "fd00::20", "100.101.102.103")) {
            assertTrue(host, accepts(host))
        }
        val others =
            listOf(
                "127.0.0.1",
                "127.8.8.8",
                "::1",
                "::ffff:127.0.0.1",
                "0.0.0.0",
                "::",
                "169.254.1.1",
                "fe80::1",
                "224.0.0.1",
                "255.255.255.255",
                "203.0.113.9",
                "2001:db8::1",
                "localhost",
                "bench.local",
                "bench.tail1234.ts.net",
                "192.168.1",
                "192.168.001.020",
                "3232235796",
            )
        for (host in others) assertFalse(host, accepts(host))
    }

    @Test
    fun anAddressOfThePhoneItselfIsNotUsed() {
        val own = setOf("192.168.1.20", "fd00::20")
        assertFalse(accepts("192.168.1.20", own))
        assertFalse(accepts("fd00:0:0::20", own))
        assertFalse(accepts("::ffff:192.168.1.20", own))
        assertTrue(accepts("192.168.1.21", own))
    }

    @Test
    fun aNetworkOfWhichNothingIsToldKeepsItsAddresses() {
        val home = Address("192.168.1.20", 22)
        val moved = Address("192.168.7.4", 22)
        val tailnet = Address("100.101.102.103", 22)
        assertEquals(listOf(moved, tailnet), keptWays(listOf(moved), listOf(home, tailnet)))
        assertEquals(listOf(home, tailnet), keptWays(emptyList(), listOf(home, tailnet)))
        assertEquals(MAX_LEARNED, keptWays(List(20) { Address("10.0.0.$it", 22) }, listOf()).size)
    }
}
