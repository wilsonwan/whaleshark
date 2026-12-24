package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SessionBackgroundTest {
    private fun read(vararg entries: JsonObject) =
        readBackground(
            Fields(buildJsonObject { put("background", JsonArray(entries.toList())) }, "data")
        )

    private fun entry(kind: String, how: String? = null) = buildJsonObject {
        put("id", "b1")
        put("kind", kind)
        put("text", "pnpm dev")
        put("since", 5)
        put("canStop", true)
        if (how != null)
            putJsonObject("end") {
                put("at", 9)
                put("how", how)
            }
    }

    @Test
    fun anOlderServerSendsNone() {
        assertNull(readBackground(Fields(JsonObject(emptyMap()), "data")))
    }

    @Test
    fun whatRunsHasNoEnd() {
        assertEquals(
            listOf(
                SessionBackground(
                    "b1",
                    BackgroundKind.COMMAND,
                    "pnpm dev",
                    5,
                    null,
                    true,
                    null,
                )
            ),
            read(entry("command")),
        )
    }

    @Test
    fun wordsOfALaterServerAreReadAsTheNearestKnownOnes() {
        val read = read(entry("dream", "vanished"))?.single()
        assertEquals(BackgroundKind.OTHER, read?.kind)
        assertEquals(BackgroundEnd(9, BackgroundOutcome.DONE), read?.end)
    }
}
