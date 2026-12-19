package io.github.wilsonwan.whaleshark

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TitleAddressTest {
    @Test
    fun httpsOrLocalHttpWithABasePathAndOptionalPort() {
        for (value in
            listOf(
                "https://example.org/v1",
                "HTTPS://example.org:443/",
                "http://localhost:11434/v1",
                "http://127.255.1.2",
                "http://[::1]:9090/v1",
                "http://127.1",
                "http://0x7f000001",
                "https://example.org/".padEnd(2048, 'x'),
            )) assertTrue(value, validTitleAddress(value))
    }

    @Test
    fun rejectsInvalidAuthoritiesNonLocalHttpAndExtraUrlParts() {
        for (value in
            listOf(
                "",
                "localhost",
                "ftp://localhost",
                "https:///v1",
                "https://:443",
                "https://example.org:65536",
                "https://user:pass@example.org",
                "https://@example.org",
                "https://example.org/?",
                "https://example.org/#",
                "https://example.org/white space",
                "https://example.org/\\v1",
                "https://example.org/\u0001",
                "http://example.org",
                "http://localhost.example.org",
                "http://127.0.0.1.example.org",
                "http://127.0.0.256",
                "http://[::2]",
                "http://[::ffff:127.0.0.1]",
                "https://example.org/".padEnd(2049, 'x'),
            )) assertFalse(value, validTitleAddress(value))
    }
}
