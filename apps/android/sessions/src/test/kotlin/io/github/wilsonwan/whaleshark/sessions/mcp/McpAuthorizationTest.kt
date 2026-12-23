package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.protocol.McpSignInPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class McpAuthorizationTest {
    private val redirect = "http://127.0.0.1:54321/mcp/callback"
    private val state = "s".repeat(43)
    private val back = "redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Fmcp%2Fcallback"
    private val usual =
        "response_type=code&client_id=a&$back&state=$state&code_challenge=b&code_challenge_method=S256&scope=a+b"

    private fun check(
        query: String = usual,
        address: String = "https://login.example.com/authorize?$query",
        issuer: String = "https://login.example.com",
        token: String = "https://login.example.com/token",
    ) = McpAuthorization.check(McpSignInPage(address, issuer, token, true), redirect)

    @Test
    fun aGoodPageIsTaken() {
        val page = checkNotNull(check())
        assertEquals(state, page.state)
        assertEquals("https://login.example.com", page.issuer)
        assertEquals("https://login.example.com/authorize?$usual", page.address)
        assertFalse(state in "$page")
        assertNotNull(check("$back&state=$state"))
        assertNotNull(check(token = "https://login.example.com/token?tenant=a"))
        assertNotNull(check(issuer = "https://login.example.com:8443/a"))
        assertNotNull(check(issuer = "https://[2606:4700::1111]"))
        assertNotNull(check(issuer = "https://8.8.8.8"))
    }

    @Test
    fun aPageThatAsksForSomethingElseIsRefused() {
        for (query in
            listOf(
                "",
                "state=$state",
                back,
                "$back&state=short",
                "$back&state=$state&state=$state",
                "$back%2F&state=$state",
                "redirect_uri=https%3A%2F%2Fevil.example.com&state=$state",
                "$usual&response_type=token",
                "$back&state=$state&response_type=token",
                "$back&state=$state&code_challenge_method=plain",
                "$usual&STATE=a",
                "$usual&Redirect_Uri=a",
                "$usual&a=%zz",
                "$usual&a=%00",
                "$usual&a=%E2%80%A8",
            ) +
                listOf(
                        "code",
                        "error",
                        "client_secret",
                        "code_verifier",
                        "access_token",
                        "refresh_token",
                        "id_token",
                        "grant_type",
                        "response_mode",
                        "request",
                        "request_uri",
                        "Request_URI",
                        "%72equest",
                    )
                    .map { "$usual&$it=a" }) assertNull(query, check(query))
    }

    @Test
    fun theTokenEndpointHasNoParametersOfTheSignIn() {
        for (name in listOf("state", "client_id", "scope", "code", "client_secret")) assertNull(
            name,
            check(token = "https://login.example.com/token?$name=a"),
        )
        assertNull(check(issuer = "https://login.example.com/?a=b"))
    }

    @Test
    fun allThreeAddressesArePublicHttpsOnes() {
        val bad =
            listOf(
                "http://login.example.com",
                "javascript://login.example.com",
                "intent://login.example.com",
                "https://",
                "https:///a",
                "https://name@login.example.com",
                "https://name:word@login.example.com",
                "https://login.example.com:0",
                "https://login.example.com:65536",
                "https://login.example.com:a",
                "https://login.example.com\\a",
                "https://login.example.com/a b",
                "https://login.example.com/#a",
                "https://login.example.com/\n",
                "https://login.exämple.com",
                "https://login%2eexample.com",
                "https://login..example.com",
                "https://localhost",
                "https://localhost.",
                "https://a.LOCALHOST",
                "https://127.0.0.1",
                "https://127.1",
                "https://2130706433",
                "https://0x7f.0.0.1",
                "https://0x7f000001",
                "https://0177.0.0.1",
                "https://127.0.0.1.",
                "https://0.0.0.0",
                "https://10.1.2.3",
                "https://100.64.0.1",
                "https://169.254.169.254",
                "https://172.16.0.1",
                "https://172.31.255.255",
                "https://192.0.0.1",
                "https://192.0.2.1",
                "https://192.88.99.1",
                "https://192.168.1.1",
                "https://198.19.0.1",
                "https://198.51.100.1",
                "https://203.0.113.1",
                "https://224.0.0.1",
                "https://255.255.255.255",
                "https://1.2.3.256",
                "https://[::1]",
                "https://[::]",
                "https://[::ffff:8.8.8.8]",
                "https://[fe80::1]",
                "https://[fd00::1]",
                "https://[2001::1]",
                "https://[2001:db8::1]",
                "https://[2002::1]",
                "https://[3fff::1]",
                "https://[ff02::1]",
                "https://[2606:4700::1",
                "https://[1.2.3.4]",
                "https://" + "a.".repeat(200) + "com",
            )
        for (address in bad) {
            assertNull(address, check(address = "$address?$usual"))
            assertNull(address, check(issuer = address))
            assertNull(address, check(token = address))
        }
        for (address in
            listOf("172.32.0.1", "100.128.0.1", "192.0.1.1", "198.20.0.1")) assertNotNull(
            address,
            check(issuer = "https://$address"),
        )
        assertNotNull(check(issuer = "https://[2001:200::1]"))
        assertNull(check(issuer = "https://login.example.com/" + "a".repeat(2048)))
        assertNull(check("$usual&a=" + "a".repeat(16 * 1024)))
    }
}
