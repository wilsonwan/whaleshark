package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

private const val KILN = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10"

class ComputersTest {
    private val events = ExportedExamples.table("events")
    private val methods = ExportedExamples.table("methods")

    private val kiln =
        checkNotNull(
            ListedComputer.readOrNull(events.objects("computers.changed").first().obj("computer"))
        )

    @Test
    fun everyExampleReadsAndIsWrittenAsItWas() {
        val examples = events.objects("computers.changed")
        for (example in examples) {
            val read = checkNotNull(Computers.changed(Event(Computers.CHANGED, example)))
            assertEquals(example.getValue("computer"), read.computer?.json() ?: JsonNull)
        }
        val call = Computers.subscribe()
        for (example in methods.obj(call.method.name).objects("result")) call.method.result(example)
        assertEquals(
            listOf(true, false),
            examples.take(2).map {
                checkNotNull(ListedComputer.readOrNull(it.obj("computer"))).canConnect
            },
        )
    }

    @Test
    fun whereAComputerWasReachedIsToldAsInTheExample() {
        val example = methods.obj("computers.reached").objects("params").single()
        val call = Computers.reached("studio.example", 2222, kiln.hostKeys)
        assertEquals("computers.reached", call.method.name)
        assertEquals(example, call.params)
    }

    @Test
    fun theListKnowsItsSettingsByTheComputersId() {
        assertEquals(KILN, Computers.ofSetting(Computers.settingName(KILN)))
        for (name in listOf("computer.kiln", "server.computer", "computer/$KILN", KILN)) assertNull(
            name,
            Computers.ofSetting(name),
        )
    }

    @Test
    fun aComputerThatCouldMisleadIsNotOnTheList() {
        val json = kiln.json()
        fun reads(change: Pair<String, JsonPrimitive>) =
            ListedComputer.readOrNull(JsonObject(json + change))
        for (name in listOf("Kiln", "Köksdator 🍳", "工房", "a".repeat(255))) assertNotNull(
            name,
            reads("name" to JsonPrimitive(name)),
        )
        for (name in
            listOf(
                "two\nlines",
                "Kiln\u202e6",
                "\u200b",
                " Kiln",
                "Kiln\u00a0",
                "",
                "\u3164",
                "a".repeat(256),
            )) assertNull(name, reads("name" to JsonPrimitive(name)))
        for (user in listOf("-oProxyCommand=x", "sam\nHost *", "")) assertNull(
            user,
            reads("user" to JsonPrimitive(user)),
        )
        for (address in listOf("-oProxyCommand=x", "a b", "")) assertNull(
            address,
            ListedComputer.readOrNull(
                JsonObject(
                    json +
                        ("addresses" to
                            JsonArray(
                                listOf(
                                    JsonObject(
                                        mapOf(
                                            "address" to JsonPrimitive(address),
                                            "port" to JsonPrimitive(22),
                                        )
                                    )
                                )
                            ))
                )
            ),
        )
    }

    @Test
    fun aLongRsaKeyIsRead() {
        val rsa = kiln.copy(hostKeys = listOf(ListedKey("ssh-rsa", "A".repeat(1366) + "==")))
        assertEquals(rsa, ListedComputer.readOrNull(rsa.json()))
    }

    @Test
    fun aPhoneCallsItselfWhatOthersCanShow() {
        assertEquals("Pixel 6", AccessOpening.deviceName(" Pixel\u200b6\n"))
        assertEquals("a".repeat(64), AccessOpening.deviceName("a".repeat(80)))
        assertEquals("Phone", AccessOpening.deviceName("\u200b"))
        assertEquals("Ada's 🍳", AccessOpening.deviceName("Ada's 🍳"))
        val faces = "🍳".repeat(70)
        assertEquals("🍳".repeat(64), AccessOpening.deviceName(faces))
    }
}
