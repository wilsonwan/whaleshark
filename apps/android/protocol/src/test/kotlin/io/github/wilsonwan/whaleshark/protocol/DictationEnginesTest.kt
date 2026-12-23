package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class DictationEnginesTest {
    private val events = ExportedExamples.table("events")

    @Test
    fun theStateListsEachCloudProviderWithItsKeyAndConsent() {
        val example = events.objects("dictation.changed").first { "cloud" in it }
        val state =
            (readDictationEvent(Event("dictation.changed", example)) as DictationEvent.Changed)
                .state
        val providers = example.obj("cloud").objects("providers")
        assertEquals(providers.map { it.str("id") }, state.cloud.map { it.id })
        assertEquals(
            providers.map { it["keySet"]?.jsonPrimitive?.boolean },
            state.cloud.map { it.keySet },
        )
        assertEquals(
            providers.map { it["keySharing"]?.jsonPrimitive?.content == "borrowed" },
            state.cloud.map { it.keyBorrowed },
        )
        assertTrue(state.cloud.any { it.keyBorrowed })
        val older = example.filterKeys { it != "cloud" }
        val plain =
            (readDictationEvent(Event("dictation.changed", JsonObject(older)))
                    as DictationEvent.Changed)
                .state
        assertEquals("local", plain.provider)
        assertTrue(plain.cloud.isEmpty())
    }

    @Test
    fun aDictationNamesItsEngineOnlyWhenAsked() {
        assertFalse("engine" in beginDictation("project-1", null).params)
        assertEquals("groq", beginDictation("project-1", null, "groq").params.str("engine"))
        assertEquals("local", beginDictation("project-1", null, "local").params.str("engine"))
        assertThrows(IllegalArgumentException::class.java) {
            beginDictation("project-1", null, "elsewhere")
        }
    }

    @Test
    fun keysConsentAndCleanUpGoAsTheProtocolSays() {
        assertEquals(
            buildJsonObject { put("cleanUp", true) },
            configureDictation(true).params,
        )
        val key = setDictationKey("openai", "sk-test_1").params
        assertEquals("openai", key.str("provider"))
        assertEquals("sk-test_1", key.str("key"))
        for (bad in listOf("", "has space", "x".repeat(1025), "café")) assertThrows(
            IllegalArgumentException::class.java
        ) {
            setDictationKey("openai", bad)
        }
        assertThrows(IllegalArgumentException::class.java) { setDictationKey("local", "k") }
        val consent = consentDictation("xai", false).params
        assertEquals("xai", consent.str("provider"))
        assertEquals(false, consent["given"]?.jsonPrimitive?.boolean)
    }
}
