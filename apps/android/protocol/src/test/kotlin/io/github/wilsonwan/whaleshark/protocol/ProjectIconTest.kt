package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ProjectIconTest {
    private fun answer(data: String?) = buildJsonObject {
        putJsonObject("icon") {
            put("version", "v1")
            put("type", "image/png")
            if (data != null) put("data", data)
        }
    }

    private fun read(data: String?) = SessionMethods.projectIcon.result(answer(data))

    @Test
    fun readsTheBytesAndTheirAbsence() {
        val bytes = byteArrayOf(1, 2, 3)
        assertArrayEquals(bytes, read(Base64.getEncoder().encodeToString(bytes))?.data)
        assertNull(read(null)?.data)
        assertNull(SessionMethods.projectIcon.result(buildJsonObject { put("icon", JsonNull) }))
    }

    @Test
    fun refusesDataThatIsNotAnIconOfTheAllowedSize() {
        val large = Base64.getEncoder().encodeToString(ByteArray(ICON_BYTES + 1))
        for (bad in listOf("not base64!", "", large)) assertThrows(JsonReadException::class.java) {
            read(bad)
        }
    }

    @Test
    fun asksForTheTypesThePhoneDraws() {
        val params = projectIcon("p", "v1").params
        assertEquals(JsonArray(projectIconTypes.map(::JsonPrimitive)), params["types"])
        assertEquals(JsonPrimitive("v1"), params["version"])
        assertNull(projectIcon("p").params["version"])
        assertThrows(IllegalArgumentException::class.java) { projectIcon("p", "x".repeat(65)) }
    }
}
