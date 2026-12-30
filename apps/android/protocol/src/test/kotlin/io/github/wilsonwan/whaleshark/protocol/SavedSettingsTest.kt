package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SavedSettingsTest {
    private val examples = ExportedExamples.table("settingsSync")

    private fun stamp(json: JsonElement?) = json?.let { checkNotNull(SettingStamp.readOrNull(it)) }

    private fun kept(json: JsonElement?) =
        (json as? JsonObject)?.let { KeptSetting(it.getValue("value"), stamp(it["stamp"])) }

    @Test
    fun theNewestCopyIsTheOneEveryOtherAppPicks() {
        for (example in examples.objects("newest")) {
            val newest =
                newestSetting(kept(example["mine"]), kept(example["theirs"]), example.num("now"))
            assertEquals(example.str("says"), example.str("newest"), newest.name.lowercase())
        }
    }

    @Test
    fun theNextStampIsTheOneEveryOtherAppMakes() {
        for (example in examples.objects("nextStamps")) assertEquals(
            example.str("says"),
            stamp(example["next"]),
            SettingStamp.next(stamp(example["before"]), example.num("now"), "b"),
        )
    }

    @Test
    fun thePartsOfASettingMakeTheValueTheyMakeInEveryOtherApp() {
        for (example in examples.objects("ofParts")) {
            val setting = checkNotNull(FollowedSetting.of(example.str("setting")))
            val now = example["now"]
            val details = now?.takeIf { setting == FollowedSetting.AGENT_DETAILS }
            val preferences = now?.takeIf { details == null }
            assertEquals(
                example.str("setting"),
                example["value"],
                settingOfParts(
                    setting,
                    example.obj("parts"),
                    preferences?.let { readAgentPreferences(it, "now") }.orEmpty(),
                    details?.let(::readAgentDetails).orEmpty(),
                ),
            )
        }
    }

    @Test
    fun aCorrectionWinsOverWhatItCorrectsAndLosesToEveryChangeAfterThat() {
        val before = SettingStamp(1000, 2, "aaaaaaaaaaaa-bbbbbbbb")
        val corrected =
            checkNotNull(before.corrected(JsonArray(listOf(JsonPrimitive("project:a")))))
        assertEquals(before.copy(by = "aaaaaaaaaaaa-bbbbbbbb-961a2b34"), corrected)
        assertTrue(corrected > before)
        for (now in listOf(0L, 1000L, 1001L)) assertTrue(
            SettingStamp.next(before, now, "0") > corrected
        )
        val last =
            (0..3).fold(before) { stamp, step ->
                checkNotNull(stamp.corrected(JsonPrimitive(step)))
            }
        assertNull(last.corrected(JsonPrimitive(4)))
    }

    @Test
    fun whatIsNoStampReadsAsNone() {
        val good = SettingStamp(1, 2, "4f1c-9a").json()
        assertEquals(SettingStamp(1, 2, "4f1c-9a"), SettingStamp.readOrNull(good))
        for (bad in
            listOf(
                good.with("by", "Not Allowed"),
                good.with("by", ""),
                good.with("at", JsonPrimitive(-1)),
                good.with("count", JsonPrimitive(1.5)),
                JsonObject(good - "at"),
                JsonNull,
            )) assertNull("$bad", SettingStamp.readOrNull(bad))
        assertNull(SavedSettings.changed(Event(SavedSettings.CHANGED, JsonObject(emptyMap()))))
    }

    @Test
    fun aValueForThisComputerOnlyIsSentWithItsScope() {
        val call = keepSettingsHere(mapOf(FollowedSetting.BRANCH_PREFIX to JsonPrimitive("ada/")))
        assertEquals("settings.update", call.method.name)
        assertEquals(
            buildJsonObject {
                put("branchPrefix", "ada/")
                put("scope", "here")
            },
            call.params,
        )
    }
}
