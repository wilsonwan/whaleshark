package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ComputerLinksTest {
    private val events = ExportedExamples.table("events")
    private val methods = ExportedExamples.table("methods")

    private fun params(method: String) = methods.obj("computerLinks.$method").objects("params")

    private fun results(method: String) = methods.obj("computerLinks.$method").objects("result")

    private fun JsonObject.text(name: String) = (getValue(name) as JsonPrimitive).content

    private fun JsonObject.named() = NamedComputer(text("computer"), text("name"))

    @Test
    fun everyCallIsMadeAsInTheExamples() {
        assertEquals(params("subscribe").single(), ComputerLinks.subscribe().params)
        val key = params("key").single()
        val hub = key.text("hub")
        val lamp = key.text("computer")
        assertEquals(key, ComputerLinks.key(hub, lamp).params)
        assertEquals(
            params("switch").filter { "uses" in it || "takes" in it },
            listOf(
                    ComputerLinks.switch(hub, LinkSwitch.USES, on = true),
                    ComputerLinks.switch(hub, LinkSwitch.TAKES, on = false),
                )
                .map { it.params },
        )
        val admit = params("admit").single()
        assertEquals(admit, ComputerLinks.admit(hub, admit.named(), admit.text("key")).params)
        val join = params("join").single()
        val keys =
            join.getValue("hostKeys").jsonArray.map {
                ListedKey(it.jsonObject.text("type"), it.jsonObject.text("encoded"))
            }
        val addresses = listOf(ListedAddress("192.168.1.20", 22))
        assertEquals(join, ComputerLinks.join(hub, join.named(), "sam", addresses, keys).params)
        assertEquals(
            params("end"),
            listOf(ComputerLinks.end(lamp), ComputerLinks.end(lamp, out = true)).map { it.params },
        )
        assertEquals(params("allow").single(), ComputerLinks.allow(lamp).params)
    }

    @Test
    fun everyStateAndAnswerIsRead() {
        val (none, open, closed) =
            results("subscribe").map { ComputerLinks.subscribe().method.result(it) }
        assertNull(none.hub)
        assertEquals(listOf(true, true), LinkSwitch.entries.map(open::has))
        assertEquals("open", open.to.single().state)
        assertEquals(1765450800000, open.from.single().lastAt)
        assertEquals(listOf(true, false), LinkSwitch.entries.map(closed::has))
        assertNotNull(closed.closed)
        assertEquals("Kiln cannot be reached now.", closed.to.single().message)
        assertEquals(setOf(open.from.single().computer), closed.out)
        assertNotNull(closed.problem)
        for (example in events.objects(ComputerLinks.CHANGED)) assertNotNull(
            ComputerLinks.changed(Event(ComputerLinks.CHANGED, example))
        )
        val key = ComputerLinks.key("", "").method.result(results("key").single())
        assertEquals(open.to.single().key, key)
        val (admitted, noAddress, failed, waits) = results("admit").map(::admission)
        assertEquals("sam", (admitted as LinkAdmission.Admitted).user)
        assertEquals(emptyList<ListedAddress>(), (noAddress as LinkAdmission.Admitted).addresses)
        assertNotNull((failed as LinkAdmission.Failed).command)
        assertEquals(15_000L, (waits as LinkAdmission.Failed).waitMs)
    }

    private fun admission(json: JsonObject) =
        ComputerLinks.admit("", NamedComputer("", ""), "").method.result(json)

    @Test
    fun sharingUsesOnlyTheOneFieldBeingChanged() {
        val cases = params("switch")
        val hub = cases.first().text("hub")
        fun change(setting: WorkSetting) = ComputerLinks.switch(hub, setting).params
        assertEquals(cases[2], change(WorkSetting.Most(PermissionMode.ACCEPT_EDITS)))
        assertEquals(cases[3], change(WorkSetting.Most(null)))
        assertEquals(cases[4], change(WorkSetting.Shares(true)))
        assertEquals(JsonObject(cases[5] - "atOnce"), change(WorkSetting.Turn(ShareTurn.LESS)))
        assertEquals(JsonObject(cases[5] - "turn"), change(WorkSetting.AtOnce(4)))
        assertEquals(cases[6], change(WorkSetting.AtOnce(null)))
        for (n in listOf(0, 101)) assertThrows(IllegalArgumentException::class.java) {
            change(WorkSetting.AtOnce(n))
        }
    }

    @Test
    fun sharingIsOptionalAndOnlyTheTurnFallsBack() {
        val states = results("subscribe")
        val open = ComputerLinks.subscribe().method.result(states[1])
        assertEquals(true, open.shares)
        assertEquals(ShareTurn.PREFER, open.turn)
        assertEquals(PermissionMode.ACCEPT_EDITS, open.most)
        assertEquals(AgentsAtOnce(8, 4), open.atOnce)
        val old = ComputerLinks.subscribe().method.result(states[2])
        assertEquals(false, old.offersSharing)
        assertNull(old.shares)
        assertNull(old.most)
        fun changed(field: String, value: JsonElement) =
            ComputerLinks.changed(
                Event(ComputerLinks.CHANGED, JsonObject(states[1] + (field to value)))
            )
        assertEquals(ShareTurn.NORMAL, changed("turn", JsonPrimitive("later"))?.turn)
        assertNull(changed("shares", JsonPrimitive("no")))
        assertNull(changed("most", JsonPrimitive("later")))
        for (field in listOf("chosen", "bySize")) for (count in listOf(0, 1, 100, 101)) {
            val value =
                JsonObject(
                    states[1].getValue("atOnce").jsonObject + (field to JsonPrimitive(count))
                )
            assertEquals(count in 1..100, changed("atOnce", value)?.offersSharing == true)
        }
        assertEquals(
            AgentsAtOnce(8),
            changed("atOnce", JsonObject(mapOf("bySize" to JsonPrimitive(8))))?.atOnce,
        )
    }

    @Test
    fun theChooserUsesServerIdsAndBoundsEveryReply() {
        val example = params("choose").single()
        val ids = example.getValue("among").jsonArray.map { (it as JsonPrimitive).content }
        fun call(among: List<String> = ids, ticket: String = example.text("ticket")) =
            ComputerLinks.choose(
                example.text("hub"),
                ticket,
                example.text("project"),
                example.text("agent"),
                among,
            )
        assertEquals(example, call().params)
        val answers = results("choose")
        val read = call().method
        assertEquals(
            listOf(
                WorkChoice.Chosen(ids.last()),
                WorkChoice.Waiting(2),
                WorkChoice.None("Kiln does not have the folder"),
            ),
            answers.map(read::result),
        )
        fun computers(n: Int) = List(n) { java.util.UUID(1, it.toLong()).toString() }
        for (n in listOf(1, 33)) call(computers(n))
        for (bad in listOf(emptyList(), computers(34), ids + ids, listOf("office"))) assertThrows(
            IllegalArgumentException::class.java
        ) {
            call(bad)
        }
        for (bad in listOf("short", "a".repeat(65), "not valid")) assertThrows(
            IllegalArgumentException::class.java
        ) {
            call(ticket = bad)
        }
        fun place(n: Int) = read.result(JsonObject(answers[1] + ("place" to JsonPrimitive(n))))
        for (n in listOf(1, 1000)) assertEquals(WorkChoice.Waiting(n), place(n))
        for (n in listOf(0, 1001)) assertThrows(JsonReadException::class.java) { place(n) }
        for (bad in
            listOf(
                answers[0] + ("computer" to JsonPrimitive("office")),
                answers[2] + ("message" to JsonPrimitive("a".repeat(2001))),
                answers[1] + ("state" to JsonPrimitive("unknown")),
            )) assertThrows(JsonReadException::class.java) { read.result(JsonObject(bad)) }
    }

    @Test
    fun aStateOutsideTheLimitsIsNotRead() {
        val example = results("subscribe")[1]
        fun reads(name: String, value: JsonElement) =
            ComputerLinks.changed(
                Event(ComputerLinks.CHANGED, JsonObject(example + (name to value)))
            ) != null
        val to = example.getValue("to").jsonArray.single().jsonObject
        fun with(name: String, value: String) =
            JsonArray(listOf(JsonObject(to + (name to JsonPrimitive(value)))))
        assertEquals(true, reads("to", JsonArray(List(32) { to })))
        assertEquals(false, reads("to", JsonArray(List(33) { to })))
        for ((name, value) in
            listOf(
                "computer" to "../lamp",
                "name" to "two\nlines",
                "key" to "short",
                "state" to "Not a word",
                "message" to "a".repeat(1001),
            )) assertEquals(name, false, reads("to", with(name, value)))
        assertEquals(false, reads("out", JsonArray(listOf(JsonPrimitive("lamp")))))
        assertEquals(false, reads("takes", JsonPrimitive("true")))
        assertEquals(false, reads("closed", JsonPrimitive("two\nlines")))
        val waits = results("admit").last()
        for (time in listOf(0, 999, 600_001)) assertThrows(JsonReadException::class.java) {
            admission(JsonObject(waits + ("waitMs" to JsonPrimitive(time))))
        }
    }

    @Test
    fun aWayNeedsAKeyThatThisDeviceVerifiedButNoAddress() {
        val computer = NamedComputer("kiln", "Kiln")
        assertThrows(IllegalArgumentException::class.java) {
            ComputerLinks.join("hub", computer, "sam", emptyList(), emptyList())
        }
        ComputerLinks.join(
            "hub",
            computer,
            "sam",
            emptyList(),
            listOf(ListedKey("ssh-ed25519", "AAAA")),
        )
    }
}
