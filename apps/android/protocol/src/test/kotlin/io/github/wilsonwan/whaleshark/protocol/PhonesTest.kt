package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class PhonesTest {
    @Test
    fun anArrivalNamesTheKeyOfTheCode() {
        val example = ExportedExamples.root.obj("methods").obj("phones.arrived").objects("params")
        val call = Phones.arrived(ByteArray(32) { 1 })
        assertEquals("phones.arrived", call.method.name)
        assertEquals(example.single(), call.params)
        assertThrows(IllegalArgumentException::class.java) { Phones.arrived(ByteArray(31)) }
    }

    private fun phone(name: String, at: Int, connected: Boolean, key: String?, device: String?) =
        buildJsonObject {
            put("id", "0".repeat(32))
            put("name", name)
            put("addedAt", JsonNull)
            put("lastConnectedAt", at)
            put("connected", connected)
            key?.let { put("key", it) }
            device?.let { put("device", it) }
        }

    @Test
    fun onlyPhonesThatAreConnectedNowAreNamedEachOnce() {
        val data = buildJsonObject {
            putJsonArray("phones") {
                add(phone("Early", 1, true, "a", "phone"))
                add(phone("Late", 5, true, null, null))
                add(phone("Away", 9, false, "b", "phone"))
                add(phone("Laptop", 9, true, "c", "computer"))
                add(phone("By hand too", 3, false, "d", "phone"))
            }
            putJsonArray("byHand") {
                for ((id, key) in listOf(1 to "d", 2 to "e", 3 to "e", 4 to null)) addJsonObject {
                    put("id", id)
                    put("name", "Hand $id")
                    key?.let { put("key", it) }
                }
            }
        }
        assertEquals(
            listOf("Late", "By hand too", "Early", "Hand 2", "Hand 4"),
            Phones.readChanged(Event("phones.changed", data))!!.connected,
        )
        assertNull(Phones.readChanged(Event("phones.other", data)))
    }

    @Test
    fun aListOfAnEarlierServerReadsWithoutPhonesByHand() {
        val names =
            ExportedExamples.table("events").objects("phones.changed").map {
                Phones.readChanged(Event("phones.changed", it))!!.connected
            }
        assertEquals(listOf(emptyList(), listOf("Pixel 11"), listOf("Pixel 11", "Phone")), names)
    }

    @Test
    fun aLongNameIsCutToTheProtocolsLimit() {
        val sent = Phones.introduce("x".repeat(2000)).params.getValue("name")
        assertEquals(JsonPrimitive("x".repeat(1024)), sent)
    }
}
