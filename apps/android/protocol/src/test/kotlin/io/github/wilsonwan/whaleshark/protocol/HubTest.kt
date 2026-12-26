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
        assertEquals(
            params("hub.reach"),
            listOf(Hub.reach(KILN, on = true), Hub.reach(KILN, on = false)).map { it.params },
        )
        val (first, later) = params("hub.follow")
        assertEquals(first, Hub.follow(null).params)
        val after = later.getValue("after").jsonObject
        assertEquals(later, Hub.follow(HubCursor(after.text("epoch"), 2)).params)
    }

    @Test
    fun devicesOfTheHub() {
        val status = Hub.devices()
        assertEquals(params("hub.devices").single(), status.params)
        val (hub, member) = results("hub.devices").map { status.method.result(it) }
        val device = checkNotNull(hub.list).devices.single()
        assertEquals(device.key, member.affected.single().key)
        assertEquals(true, hub.computers.single().on)
        assertEquals(1L, hub.computers.single().applied)
        val approve = Hub.approveDevice(device.key, "Pixel", "phone", "abcdef123456")
        assertEquals(params("hub.approveDevice").single(), approve.params)
        assertEquals(2L, approve.method.result(results("hub.approveDevice").single()))
        val remove = Hub.removeDevice(device.key)
        assertEquals(params("hub.removeDevice").single(), remove.params)
        assertEquals(
            Hub.Removal(3, true),
            remove.method.result(results("hub.removeDevice").single()),
        )
        val on = Hub.switchDevices(KILN, true)
        assertEquals(
            params("hub.switchDevices"),
            listOf(
                    on,
                    Hub.switchDevices(KILN, false),
                    Hub.switchDevices(KILN, false, listOf(device.key)),
                )
                .map { it.params },
        )
        assertEquals(
            listOf(false, true),
            results("hub.switchDevices").map { on.method.result(it).done },
        )
        val computers = Hub.deviceComputers()
        assertEquals(params("hub.deviceComputers").single(), computers.params)
        assertEquals(
            KILN,
            computers.method.result(results("hub.deviceComputers").single()).single().id,
        )
    }

    @Test
    fun everyStateIsRead() {
        val read = results("hub.subscribe").map { Hub.subscribe().method.result(it) }
        assertEquals(listOf(null) + List(6) { KILN }, read.map { it.hub })
        assertEquals("cannot", read[5].link?.message?.split(' ')?.get(2))
        val hub = read.last()
        assertEquals("Lamp", hub.members?.single()?.name)
        assertEquals("Old laptop", hub.removed.single().name)
        assertNotNull(hub.closed)
        assertEquals(HubReach(true, setOf(lamp.computer)), hub.reach)
        assertEquals("unreachable", read.firstNotNullOf { it.reachHere }.state)
        for (example in events.objects(Hub.CHANGED)) assertNotNull(
            Hub.changed(Event(Hub.CHANGED, example))
        )
        assertNull(Hub.changed(Event(Hub.CHANGED, JsonObject(emptyMap()))))
        val (admitted, removed, failed, waits) =
            results("hub.admit").map {
                Hub.admit(lamp, "", again = false).method.result(it)
            }
        assertEquals("sam", (admitted as HubAdmission.Admitted).user)
        assertEquals(HubAdmission.Removed, removed)
        assertNotNull((failed as HubAdmission.Failed).command)
        assertNull(failed.waitMs)
        assertEquals(15_000L, (waits as HubAdmission.Failed).waitMs)
    }

    @Test
    fun theMcpServersOfTheHubAreReadWithWhoMayUseThem() {
        val read = results("hub.subscribe").map { Hub.subscribe().method.result(it) }
        val here = checkNotNull(read[3].mcpHere)
        assertEquals(
            listOf(
                HubMcpServer("d1", "docs", McpStatus.OK, false),
                HubMcpServer("n1", "notes", McpStatus.NEEDS_SECRET, true),
            ),
            here.servers,
        )
        assertEquals(
            listOf(HubMcpOut("d1", McpScope.PROJECT, "p1"), HubMcpOut("n1", null, null)),
            here.out,
        )
        assertEquals(
            listOf(HubMcpMoved("n1", "d1", true), HubMcpMoved("n2", "n1", false)),
            here.moved,
        )
        assertNotNull(read[4].mcpHere?.message)
        assertNull(read[5].mcpHere)
        val hub = read.last()
        assertEquals(listOf(null, listOf(lamp.computer)), hub.mcp?.map { it.computers })
        assertEquals(lamp.computer, hub.mcp?.first()?.uses?.single()?.computer)
        assertEquals(listOf("n2"), hub.mcpBefore)
        assertNull(read[2].mcp)
    }

    @Test
    fun everyChangeOfAnMcpServerOnTheHubIsMadeAsInTheExamples() {
        val (every, moved) = params("hub.mcpAdd")
        val saved = HubMcp.add(definition(every), null, app).method
        assertEquals("docs", saved.result(results("hub.mcpAdd").single()).name)
        assertEquals(every, HubMcp.add(definition(every), null, app).params)
        val chosen = listOf(lamp.computer)
        assertEquals(moved, HubMcp.add(definition(moved), chosen, app, moved = true).params)
        assertEquals(
            params("hub.mcpShare"),
            listOf(HubMcp.share("d1", null, app), HubMcp.share("n1", chosen, app)).map {
                it.params
            },
        )
        assertEquals(params("hub.mcpKeep").single(), HubMcp.keep("n2").params)
        assertEquals(
            params("hub.mcpLeaveOut"),
            listOf(
                    HubMcp.leaveOut(HubMcpOut("d1", null, null), true),
                    HubMcp.leaveOut(HubMcpOut("d1", McpScope.PROJECT, "p1"), false),
                    HubMcp.leaveOut(HubMcpOut("n1", McpScope.AGENT, "codex"), true),
                )
                .map { it.params },
        )
        assertEquals(
            params("hub.mcpMove"),
            listOf(HubMcp.move("n1", "d1"), HubMcp.move("n1", null)).map { it.params },
        )
        for (wrong in listOf(listOf("lamp"), chosen + chosen)) assertThrows(
            IllegalArgumentException::class.java
        ) {
            HubMcp.share("d1", wrong, app)
        }
    }

    private val app = "0123456789ab"

    private fun definition(raw: JsonObject) =
        McpDefinition(
            raw.text("name"),
            raw.getValue("enabled") == JsonPrimitive(true),
            exampleTransport(raw.obj("transport")),
        )

    @Test
    fun noticesAreReadWithTheComputerThatTheHubNames() {
        val all = Hub.follow(null).method.result(results("hub.follow").first())
        assertEquals(5, all.seq)
        val (asks, failed, ended, guest, hub) = all.notices.map { it.notice }
        assertEquals(setOf(lamp.computer), all.notices.map { it.computer }.toSet())
        asks as HubNotice.Standing
        assertEquals("needs-you", asks.notice.cause)
        assertEquals("Wants to run pnpm test", asks.text)
        assertEquals(true, failed.subject.automation)
        assertNull((failed as HubNotice.Standing).text)
        assertEquals(HubNotice.Ended(asks.id, asks.subject), ended)
        assertEquals(true, guest.subject.guest)
        assertEquals("A guest link was made for Ada", (guest as HubNotice.Standing).title)
        assertEquals(NoticeSubject("hub", NoticeAbout.CHANGE), hub.subject)
        assertEquals("Attic is your hub now", (hub as HubNotice.Standing).title)
        assertEquals("0123456789ab", hub.notice.by)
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
            listOf(2L, 3L, 4L, 5L),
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
