package io.github.wilsonwan.whaleshark

import org.junit.Assert.assertEquals
import org.junit.Test

class TitleAddressTest {
    @Test
    fun addressesMatchTheTitleEndpointSchema() {
        val cases =
            listOf(
                "https://example.org/v1" to true,
                "HTTPS://EXAMPLE.ORG:443/" to true,
                "HTTP://LOCALHOST:11434/v1" to true,
                "http://localhost." to false,
                "http://localhost.example.org" to false,
                "http://127.0.0.1.example.com" to false,
                "http://127.255.1.2" to true,
                "http://127.1" to true,
                "http://127.0.0.256" to false,
                "http://2130706433" to true,
                "http://2130706432" to true,
                "http://2130706431" to false,
                "http://0x7f000001" to true,
                "http://[::1]:9090/v1" to true,
                "http://[::2]" to false,
                "http://[::ffff:127.0.0.1]" to false,
                "https://[::ffff:127.0.0.1]" to true,
                "http://%6cocalhost/v1" to true,
                "http://%31%32%37.0.0.1/v1" to true,
                "https://example%2Forg/v1" to false,
                "https://user:pass@example.org" to false,
                "https://user@example.org" to false,
                "https://@example.org" to false,
                "https://example.org/\\v1" to false,
                "https://example.org/?q=1" to false,
                "https://example.org/?" to false,
                "https://example.org/#fragment" to false,
                "https://example.org/#" to false,
                "https://example.org/white space" to false,
                "https://example.org/\u0001" to false,
                "https://example.org/\u00a0" to false,
                "" to false,
                "localhost" to false,
                "http://example.org" to false,
                "ftp://localhost" to false,
                "https:///v1" to false,
                "https://:443" to false,
                "https://example.org:65536" to false,
                "https://example.org/".padEnd(2048, 'x') to true,
                "https://example.org/".padEnd(2049, 'x') to false,
            )
        for ((address, expected) in cases) assertEquals(
            address,
            expected,
            validTitleAddress(address),
        )
    }
}
