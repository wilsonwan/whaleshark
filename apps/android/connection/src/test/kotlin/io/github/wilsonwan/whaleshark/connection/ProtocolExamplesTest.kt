package io.github.wilsonwan.whaleshark.connection

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolExamplesTest {
    @Test
    fun theExportedProtocolExamplesAreOnTheTestClasspath() {
        val stream = checkNotNull(javaClass.getResourceAsStream("/protocol-examples.json"))
        val root =
            Json.parseToJsonElement(stream.use { it.readBytes().decodeToString() }).jsonObject
        assertTrue(root.isNotEmpty())
    }
}
