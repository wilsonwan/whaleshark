package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.VisualChecks
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolExamplesTest {
    private val root by lazy {
        val stream = checkNotNull(javaClass.getResourceAsStream("/protocol-examples.json"))
        Json.parseToJsonElement(stream.use { it.readBytes().decodeToString() }).jsonObject
    }

    @Test
    fun theExportedProtocolExamplesAreOnTheTestClasspath() {
        assertTrue(root.isNotEmpty())
    }

    @Test
    fun theServerKnowsEveryFeatureThatThePhoneAnnounces() {
        val known = root.getValue("serverFeatures").jsonArray.map { it.jsonPrimitive.content }
        val announced = announcedFeatures + VisualChecks.FEATURE
        assertEquals("Not in serverFeatures of version.ts", emptyList<String>(), announced - known)
    }
}
