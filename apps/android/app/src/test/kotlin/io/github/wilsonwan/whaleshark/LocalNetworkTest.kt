package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class LocalNetworkTest {
    @Test
    fun permissionFiltersOnlyLanWithoutChangingSavedAddresses() {
        val lan =
            listOf(
                "10.1.2.3",
                "172.16.0.0",
                "172.31.255.255",
                "192.168.1.2",
                "::ffff:192.168.1.20",
                "::FFFF:c0a8:0114",
                "0:0:0:0:0:ffff:0a00:1",
                "0:0::0:ffff:172.16.0.1",
                "169.254.0.1",
                "fc00::1",
                "fdff::",
                "fe80::1%wlan0",
                "febf::",
                "x.LOCAL.",
            )
        val public =
            listOf(
                "100.64.0.1",
                "::ffff:100.64.0.1",
                "::ffff:8.8.8.8",
                "2001:db8::ffff:192.168.1.20",
                "FD7A:115C:A1E0::1",
                "work.ts.net",
                "172.15.0.1",
                "172.32.0.1",
                "169.255.0.1",
                "fbff::1",
                "fec0::1",
                "10.1.2.256",
                "notlocal",
                "not:ipv6",
            )
        for (host in lan + public) {
            val machine = MachineEntry("id", "office", "sam", listOf(Address(host, 22)))
            assertEquals(host, host in lan, machine.needsPermission(37, false))
            assertFalse(machine.needsPermission(36, false))
            assertFalse(machine.needsPermission(37, true))
            assertEquals(host, host in lan, machine.reachable(37, false) == null)
            assertSame(machine, machine.reachable(36, false))
            assertSame(machine, machine.reachable(37, true))
        }
        val entry = parsePairing(EXAMPLE).form.entry("id")
        assertEquals(listOf(entry.addresses.first()), entry.reachable(37, false)?.addresses)
        assertEquals(2, entry.addresses.size)
    }
}
