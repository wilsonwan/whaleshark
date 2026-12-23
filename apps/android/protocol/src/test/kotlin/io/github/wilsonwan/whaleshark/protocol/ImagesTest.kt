package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ImagesTest {
    private val bytes = byteArrayOf(1, 2, 3)

    private fun read(
        data: String = Base64.getEncoder().encodeToString(bytes),
        size: Long = 3,
        next: Long? = null,
        type: String = "image/png",
    ) =
        SessionMethods.readImage.result(
            buildJsonObject {
                put("mediaType", type)
                put("version", "v1")
                put("size", size)
                put("data", data)
                put("next", next?.let(::JsonPrimitive) ?: JsonNull)
            }
        )

    @Test
    fun readsAPage() {
        val page = read(size = 10, next = 3)
        assertArrayEquals(bytes, page.data)
        assertEquals(3, page.next)
        assertNull(read().next)
    }

    @Test
    fun refusesWhatIsNotAPageOfAnAllowedImage() {
        val large = ProtocolLimits.MAX_READ_IMAGE_BYTES + 1L
        fun refused(read: () -> Unit) {
            assertThrows(JsonReadException::class.java, read)
        }
        refused { read(data = "no base64!") }
        refused { read(data = "") }
        refused { read(data = "A".repeat(ProtocolLimits.MAX_IMAGE_PAGE_BYTES * 2)) }
        refused { read(size = 0) }
        refused { read(size = large) }
        refused { read(size = 3, next = 3) }
        refused { read(type = "image/svg+xml") }
    }
}
