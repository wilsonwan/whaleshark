package io.github.wilsonwan.whaleshark

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionWordsTest {
    @Test
    fun saysWhatTheDesktopAppSays() {
        val cases =
            Json.parseToJsonElement(
                    checkNotNull(javaClass.getResource("/words-cases.json")).readText()
                )
                .jsonArray
                .map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            fun said(key: String) = case[key]?.jsonPrimitive?.content?.replace("{device}", "phone")
            val refusal =
                ConnectionRefusal.valueOf(
                    checkNotNull(said("refusal")).uppercase().replace('-', '_')
                )
            assertEquals(said("short"), refusal.short)
            assertEquals(said("sentence"), refusal.sentence("office"))
            said("button")?.let { assertEquals(it, refusal.button) }
        }
    }
}
