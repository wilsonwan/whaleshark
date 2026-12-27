package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertEquals
import org.junit.Test

class TailnetTest {
    private val hint = " Tailscale looks off on this phone."

    @Test
    fun theTailnetsAddressesAreKnownByTheirText() {
        val inside =
            listOf(
                "100.64.0.0",
                "100.127.255.255",
                "fd7a:115c:a1e0::",
                "FD7A:115C:A1E0:ab12:4843:cd96:6258:b240",
                "bench.tail1234.ts.net",
                "Bench.Tail1234.TS.NET.",
            )
        val outside =
            listOf(
                "100.63.255.255",
                "100.128.0.0",
                "101.64.0.0",
                "10.100.64.1",
                "100.64.0.256",
                "100.64.0.1.example.com",
                "fd7a:115c:a1df::1",
                "fd7a:115c:a1e1::1",
                "fd7b:115c:a1e0::1",
                "bench.ts.net.example.com",
                "bench.nets.net",
                "ts.net",
                "bench",
            )
        assertEquals(
            inside.associateWith { true } + outside.associateWith { false },
            (inside + outside).associateWith(::isTailnetHost),
        )
    }

    private fun message(kind: UnreachableKind, vpn: Boolean, host: String = "100.64.0.1") =
        unreachableMessage(AttachResult.Unreachable(Address(host, 22), kind)) { vpn }

    @Test
    fun onlyATimeOutOrAnUnreachableAddressWithoutAVpnGetsTheHint() {
        val hinted = UnreachableKind.entries.filter { message(it, vpn = false).endsWith(hint) }
        assertEquals(
            UnreachableKind.entries - UnreachableKind.Dns - UnreachableKind.Refused,
            hinted,
        )
        for (kind in UnreachableKind.entries) {
            assertEquals(
                AttachResult.Unreachable(Address("100.64.0.1", 22), kind).message,
                message(kind, vpn = true),
            )
        }
    }

    @Test
    fun aLongNameLeavesRoomForTheHint() {
        val host = "a".repeat(246) + ".ts.net"
        val shown = message(UnreachableKind.TimeOut, vpn = false, host)
        assertEquals(300, shown.length)
        assertEquals(hint, shown.takeLast(hint.length))
    }
}
