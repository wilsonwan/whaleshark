package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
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
    fun fullListGroupsByKeyAndNeverByNameAndKeepsComputersAndPastTimes() {
        val current = "a".repeat(32)
        val data = buildJsonObject {
            put("currentId", current)
            putJsonArray("phones") {
                add(
                    JsonObject(
                        phone("Same", 1, true, "here", "phone") + ("id" to JsonPrimitive(current))
                    )
                )
                add(phone("Same", 7, false, "away", "computer"))
                add(phone("Same", 6, false, null, null))
                add(phone("Same", 3, false, null, null))
                add(phone("Same", 9, false, "both", "phone"))
            }
            putJsonArray("byHand") {
                addJsonObject {
                    put("id", 1)
                    put("name", "Alias")
                    put("key", "both")
                }
                addJsonObject {
                    put("id", 2)
                    put("name", "Same")
                }
            }
        }
        val list = Phones.subscribe.result(data)
        assertEquals(6, list.devices.size)
        assertEquals(
            listOf(true, false, false, false, false, false),
            list.devices.map { it.current },
        )
        assertEquals(listOf(1L, 7L, 6L, 3L, 9L, null), list.devices.map { it.lastConnectedAt })
        assertTrue(list.devices[1].computer)
        assertFalse(list.devices[1].connected)
        assertTrue(list.devices[4].connected)
        assertEquals("Alias", list.devices[4].byHand?.name)
        assertTrue(list.devices[5].pairings.isEmpty())
        assertEquals(listOf("Same", "Same", "Same"), list.connected)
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
    fun aManagedCallerAndManualAccessAreDistinctFromAnOlderList() {
        val raw = ExportedExamples.table("methods").obj("phones.subscribe").objects("result")
        val (old, manual, managed) = raw.map { Phones.subscribe.result(it) }
        assertFalse(old.knowsCurrent)
        assertNull(old.currentId)
        assertTrue(manual.knowsCurrent)
        assertNull(manual.currentId)
        assertTrue(managed.knowsCurrent)
        val phone = managed.listed.single()
        assertEquals("0123456789abcdef0123456789abcdef", phone.id)
        assertEquals(phone.id, managed.currentId)
        assertEquals(1770000000000L, phone.addedAt)
        assertTrue(phone.byHub)
        assertTrue(managed.devices.single { it.name == "Spare laptop" }.computer)
        val event = Phones.readChanged(Event("phones.changed", raw.last()))!!
        assertEquals(phone.id, event.currentId)
        assertEquals(phone.addedAt, event.listed.single().addedAt)
        val away = manual.listed.last()
        assertFalse(away.connected)
        assertNull(away.addedAt)
        assertEquals(
            raw[1].getValue("phones").jsonArray.last().jsonObject["id"],
            JsonPrimitive(away.id),
        )
    }

    @Test
    fun removingOneNamesItsPairingAndSigningOutOthersHasNoExemption() {
        val methods = ExportedExamples.table("methods")
        val remove = methods.obj("phones.remove")
        assertEquals(
            remove.objects("params").single(),
            Phones.remove("0123456789abcdef0123456789abcdef").params,
        )
        assertEquals(
            listOf(false, true),
            remove.objects("result").map { Phones.remove.result(it).keyElsewhere },
        )
        val all = methods.obj("phones.signOutOthers")
        assertEquals(JsonObject(emptyMap()), Phones.signOutOthers().params)
        assertEquals(
            listOf(Phones.SignedOut(0, false, 0), Phones.SignedOut(2, true, 1)),
            all.objects("result").map { Phones.signOutOthers.result(it) },
        )
        for (id in listOf("", "1".repeat(31), "A".repeat(32))) {
            assertThrows(IllegalArgumentException::class.java) { Phones.remove(id) }
            assertThrows(JsonReadException::class.java) {
                Phones.subscribe.result(
                    buildJsonObject {
                        putJsonArray("phones") {}
                        put("currentId", id)
                    }
                )
            }
        }
        for (field in listOf("removed", "keptByHub")) {
            val bad = JsonObject(all.objects("result").last() + (field to JsonPrimitive(-1)))
            assertThrows(JsonReadException::class.java) { Phones.signOutOthers.result(bad) }
        }
    }

    @Test
    fun aLongNameIsCutToTheProtocolsLimit() {
        val sent = Phones.introduce("x".repeat(2000)).params.getValue("name")
        assertEquals(JsonPrimitive("x".repeat(1024)), sent)
    }
}
