package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val LAMP = "8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5"

class AwaySessionsTest {
    @Test
    fun aStarterOnAnotherComputerIsRead() {
        assertEquals(AwaySession(LAMP, "s"), AwaySession.ofStarter("away-from:$LAMP:s"))
        assertEquals(AwaySession(LAMP, "a:b"), AwaySession.ofStarter("away-from:$LAMP:a:b"))
        assertEquals(AwaySession(LAMP, "s"), AwaySession.ofSender("away-from:$LAMP:s"))
        assertEquals(AwaySession(LAMP, "s"), AwaySession.ofSender("away-for:$LAMP:s"))
        assertNull(AwaySession.ofSender("s"))
        val longest = "s".repeat(128)
        assertEquals(AwaySession(LAMP, longest), AwaySession.ofStarter("away-from:$LAMP:$longest"))
    }

    @Test
    fun everyOtherIdIsNoneOfAnotherComputer() {
        for (id in
            listOf(
                "s",
                "away-for:$LAMP:s",
                "away-from:",
                "away-from:$LAMP",
                "away-from:$LAMP:",
                "away-from:$LAMP/s",
                "away-from:${LAMP.uppercase()}:s",
                "away-from:${LAMP.dropLast(1)}:s",
                "away-from:$LAMP:${"s".repeat(129)}",
            )) assertNull(id, AwaySession.ofStarter(id))
    }

    private val example =
        ExportedExamples.root.getValue("items").jsonArray.map { it.jsonObject }.first { "on" in it }

    private fun read(on: JsonElement?) =
        readItem(Fields(JsonObject(if (on == null) example - "on" else example + ("on" to on)), ""))
            .content as ItemContent.Subagent

    @Test
    fun aSubagentTellsWhereItWorks() {
        val place = example.getValue("on").jsonObject
        val read = read(place)
        assertEquals("Lamp", read.on?.name)
        assertEquals(LAMP, read.on?.computer)
        assertEquals(place["session"], JsonPrimitive(read.on?.session))
        assertNull(read(null).on)
    }

    @Test
    fun aPlaceThatDoesNotFitIsLeftOutAndTheSubagentStays() {
        val place = example.getValue("on").jsonObject
        fun with(key: String, value: String) = JsonObject(place + (key to JsonPrimitive(value)))
        for (bad in
            listOf(
                JsonNull,
                JsonPrimitive(LAMP),
                JsonObject(place - "name"),
                with("computer", "lamp"),
                with("name", ""),
                with("name", "n".repeat(256)),
                with("session", ""),
                with("session", "s".repeat(129)),
            )) assertEquals(read(null), read(bad))
    }
}
