package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

private const val KILN = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10"

class HubTest {
    private val events = ExportedExamples.table("events")
    private val methods = ExportedExamples.table("methods")

    private fun params(method: String) = methods.obj(method).objects("params")

    private fun results(method: String) = methods.obj(method).objects("result")

    private val lamp by lazy {
        val example = params("hub.remove").single()
        NamedComputer(example.text("computer"), example.text("name"))
    }

    private fun JsonObject.text(name: String) = (getValue(name) as JsonPrimitive).content

    @Test
    fun everyCallIsMadeAsInTheExamples() {
        assertEquals(params("hub.subscribe").single(), Hub.subscribe().params)
        assertEquals(params("hub.key").single(), Hub.key(KILN).params)
        val (admit, again) = params("hub.admit")
        val key = admit.text("key")
        assertEquals(admit, Hub.admit(lamp, key, again = false).params)
        assertEquals(again, Hub.admit(lamp, key, again = true).params)
        val join = params("hub.join").single()
        val keys =
            join.getValue("hostKeys").jsonArray.map {
                ListedKey(it.jsonObject.text("type"), it.jsonObject.text("encoded"))
            }
        val addresses = listOf(ListedAddress("192.168.1.20", 22))
        assertEquals(join, Hub.join(KILN, "sam", addresses, keys).params)
        assertEquals(params("hub.remove").single(), Hub.remove(lamp).params)
        val (first, later) = params("hub.follow")
        assertEquals(first, Hub.follow(null).params)
        val after = later.getValue("after").jsonObject
        assertEquals(later, Hub.follow(HubCursor(after.text("epoch"), 2)).params)
    }

    @Test
    fun everyStateIsRead() {
        val read = results("hub.subscribe").map { Hub.subscribe().method.result(it) }
        assertEquals(listOf(null, KILN, KILN, KILN, KILN), read.map { it.hub })
        assertEquals("cannot", read[3].link?.message?.split(' ')?.get(2))
        val hub = read.last()
        assertEquals("Lamp", hub.members?.single()?.name)
        assertEquals("Old laptop", hub.removed.single().name)
        assertNotNull(hub.closed)
        for (example in events.objects(Hub.CHANGED)) assertNotNull(
            Hub.changed(Event(Hub.CHANGED, example))
        )
        assertNull(Hub.changed(Event(Hub.CHANGED, JsonObject(emptyMap()))))
        val (admitted, removed, failed) =
            results("hub.admit").map {
                Hub.admit(lamp, "", again = false).method.result(it)
            }
        assertEquals("sam", (admitted as HubAdmission.Admitted).user)
        assertEquals(HubAdmission.Removed, removed)
        assertNotNull((failed as HubAdmission.Failed).command)
    }

    @Test
    fun noticesAreReadWithTheComputerThatTheHubNames() {
        val all = Hub.follow(null).method.result(results("hub.follow").first())
        assertEquals(3, all.seq)
        val (asks, failed, ended) = all.notices.map { it.notice }
        assertEquals(setOf(lamp.computer), all.notices.map { it.computer }.toSet())
        asks as HubNotice.Standing
        assertEquals("needs-you", asks.notice.cause)
        assertEquals("Wants to run pnpm test", asks.text)
        assertEquals(true, failed.subject.automation)
        assertNull((failed as HubNotice.Standing).text)
        assertEquals(HubNotice.Ended(asks.id, asks.subject), ended)
        val arrived = Hub.arrived(Event(Hub.NOTICES, events.objects(Hub.NOTICES).first()))
        assertEquals(all, arrived)
    }

    @Test
    fun aNoticeThatCouldMisleadIsLeftOutAndTheOthersStay() {
        val example = results("hub.follow").first()
        val kept = example.getValue("notices").jsonArray
        fun changed(name: String, value: String): JsonObject {
            val first = kept.first().jsonObject
            val notice = first.getValue("notice").jsonObject
            val next =
                JsonObject(
                    first + ("notice" to JsonObject(notice + (name to JsonPrimitive(value))))
                )
            return JsonObject(example + ("notices" to JsonArray(listOf(next) + kept.drop(1))))
        }
        for ((name, value) in
            listOf(
                "title" to "two\nlines",
                "title" to "Fix\u202e the page",
                "title" to "a".repeat(201),
                "project" to "\u200b",
                "text" to "a".repeat(161),
                "session" to "",
            )) assertEquals(
            "$name $value",
            listOf(2L, 3L),
            Hub.follow(null).method.result(changed(name, value)).notices.map { it.seq },
        )
        val foreign = JsonObject(kept.first().jsonObject + ("computer" to JsonPrimitive("../lamp")))
        val read =
            Hub.follow(null)
                .method
                .result(JsonObject(example + ("notices" to JsonArray(listOf(foreign)))))
        assertEquals(emptyList<KeptHubNotice>(), read.notices)
    }

    @Test
    fun anAppGivesOnlyAWayThatCanWork() {
        val address = listOf(ListedAddress("192.168.1.20", 22))
        assertThrows(IllegalArgumentException::class.java) {
            Hub.join(KILN, "sam", address, emptyList())
        }
        assertThrows(IllegalArgumentException::class.java) {
            Hub.join(KILN, "sam", emptyList(), listOf(ListedKey("ssh-ed25519", "AAAA")))
        }
        assertEquals("Computer", Hub.nameOf("\u200b"))
        assertEquals(false, Hub.isComputer("office"))
        assertEquals(JsonNull, results("hub.subscribe").first()["hub"])
    }
}
