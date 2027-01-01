package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AcpDownloadsTest {
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    @Test
    fun theDownloadRequestCarriesOnlyTheReviewedReleaseAndAttempt() {
        fun read(download: String) =
            SessionMethods.acp
                .result(
                    json(
                        """{"entries":[{"name":"Orchid","key":"orchid","version":"2.0.0","description":"","command":"./orchid","args":[],"missing":false,"update":"acpone","download":$download,"docs":"https://example.org/docs"}]}"""
                    )
                )
                .entries!!
                .single()
        val hash = "a".repeat(64)
        val entry = read("""{"bytes":123,"sha256":"$hash"}""")
        assertEquals(AcpDownload(123, hash), entry.download)
        assertEquals("https://example.org/docs", entry.docs)
        assertEquals(
            json(
                """{"action":"download","key":"orchid","version":"2.0.0","update":"acpone","requestId":"one"}"""
            ),
            downloadAcp(entry, "one").params,
        )
        assertEquals(
            json("""{"action":"cancelDownload","requestId":"one"}"""),
            cancelAcpDownload("one").params,
        )
        assertEquals(AcpDownload(null, null), read("{}").download)
        for (value in listOf("""{"bytes":-1}""", """{"sha256":"bad"}""")) assertThrows(
            JsonReadException::class.java
        ) {
            read(value)
        }
    }

    @Test
    fun localProgramsKeepLiteralArguments() {
        val details =
            readAcp(
                json(
                    """{"auth":[],"registry":{"key":"orchid","version":"1.0.0","overridden":false}}"""
                ),
                "acp",
            )
        assertEquals(AcpRegistry("orchid", "1.0.0", false), details.registry)
        val args = listOf("a b", "'quoted'", "")
        val change = setAcpProgram("acpone", "/opt/program name", args)
        assertEquals(
            args,
            change.params.getValue("program").jsonObject.getValue("args").jsonArray.map {
                it.jsonPrimitive.content
            },
        )
        assertEquals(JsonNull, setAcpProgram("acpone", null).params["program"])
        assertTrue(
            validAcpCommand("a".repeat(128), "b".repeat(4096), List(64) { "c".repeat(4096) })
        )
        assertFalse(validAcpProgram("relative/program"))
        assertFalse(validAcpProgram("x".repeat(4097)))
        assertFalse(validAcpName("a".repeat(129)))
        assertFalse(validAcpArguments(List(65) { "a" }))
    }
}
