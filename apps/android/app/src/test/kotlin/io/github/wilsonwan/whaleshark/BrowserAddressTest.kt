package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PageOrigin
import org.junit.Assert.assertEquals
import org.junit.Test

class BrowserAddressTest {
    private fun here(host: String, port: Int, path: String = "/") =
        WebAddress.Here(PageOrigin(host, port), path)

    @Test
    fun addressesOfTheComputerOpenHere() {
        for ((text, expected) in
            mapOf(
                "5173" to here("localhost", 5173),
                " 5173/cart?a=1#top " to here("localhost", 5173, "/cart?a=1#top"),
                "localhost" to here("localhost", 80),
                "LocalHost:3000" to here("localhost", 3000),
                "http://localhost:3000?a" to here("localhost", 3000, "/?a"),
                "127.0.0.1:8080/x" to here("127.0.0.1", 8080, "/x"),
                "http://0.0.0.0:8000/" to here("localhost", 8000),
                "[::1]:4000" to here("localhost", 4000),
            )) assertEquals(text, expected, webAddress(text))
        assertEquals("localhost:5173", here("localhost", 5173).shown)
        assertEquals("http://localhost:5173/", here("localhost", 5173).url)
        assertEquals("localhost/a", here("localhost", 80, "/a").shown)
    }

    @Test
    fun otherAddressesDoNot() {
        assertEquals(WebAddress.Encrypted, webAddress("https://localhost:3000"))
        assertEquals(
            WebAddress.Web("https://example.com/a", "example.com"),
            webAddress("example.com/a"),
        )
        assertEquals(
            WebAddress.Web("http://192.168.1.4:80/", "192.168.1.4"),
            webAddress("http://192.168.1.4:80/"),
        )
        assertEquals(
            WebAddress.Web("http://localhost.example.com:5173/", "localhost.example.com"),
            webAddress("http://localhost.example.com:5173/"),
        )
    }

    @Test
    fun whatIsNoAddressIsNotGuessed() {
        for (text in
            listOf(
                "",
                "0",
                "70000",
                "localhost:0",
                "hello",
                "two words",
                "file:///etc/passwd",
                "content://settings",
                "javascript:alert(1)",
                "intent://x#Intent;end",
                "http://localhost:5173@example.com/",
                "http://example.com\\@localhost:5173/",
            )) assertEquals(text, WebAddress.Unreadable, webAddress(text))
    }
}
