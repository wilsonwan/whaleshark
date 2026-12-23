package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

private const val FORGE = "server-00000000-0000-4000-8000-00000000000f-00000000"
private const val KILN = "server-00000000-0000-4000-8000-00000000000a-00000000"
private const val PREFIX = "server.branchPrefix"

@OptIn(ExperimentalCoroutinesApi::class)
class MeetingsTest {
    @Test
    fun aPhoneThatMeetsComputersEndsWithWhatEveryOtherAppEndsWith() = runTest {
        for (example in syncExamples.list("meetings")) {
            val says = example["says"].toString()
            val storage = MemoryStorage()
            val phone = SharedSettings(storage, backgroundScope) { NOW }
            phone.load()
            for (computer in example.list("computers")) {
                val server = computer()
                computer.list("settings").forEach(server.savedSettings::keep)
                meet(phone, (computer.getValue("computer") as JsonPrimitive).content, server)
            }
            val ends = example.getValue("ends").jsonObject
            assertEquals(
                says,
                ends.keys,
                storage.texts.keys
                    .filter { it.startsWith("setting.") }
                    .map { it.removePrefix("setting.") }
                    .toSet(),
            )
            for ((name, json) in ends) {
                val end = json.jsonObject
                assertEquals("$says: $name", end["value"], storage.value(name))
                val stamp = storage.stamp(name)
                end["at"]?.let { assertEquals("$says: $name", it, JsonPrimitive(stamp?.at)) }
                end["count"]?.let { assertEquals("$says: $name", it, JsonPrimitive(stamp?.count)) }
            }
            val differed =
                example.getValue("differed").jsonObject.mapValues { (_, names) ->
                    names.jsonArray.map { (it as JsonPrimitive).content }
                }
            assertEquals(
                says,
                differed,
                phone.met.value.associate { it.computer to it.had.keys.map { one -> one.wire } },
            )
        }
    }

    @Test
    fun undoGivesTheOthersTheirsAgainUnlessTheyChangedSince() = runTest {
        for (changesSince in listOf(false, true)) {
            val storage = MemoryStorage()
            val phone = phone(storage)
            val (kiln, forge) = computer() to computer()
            kiln.savedSettings.keep(PREFIX, text("kiln/"), NOW - 2000, by = KILN)
            forge.savedSettings.keep(PREFIX, text("forge/"), NOW - 1000, by = FORGE)
            meet(phone, "kiln", kiln)
            meet(phone, "forge", forge)
            assertEquals(text("forge/"), storage.value(PREFIX))
            val again = phone(storage)
            val met = again.met.value.single()
            assertEquals("forge", met.computer)
            assertEquals(
                mapOf(FollowedSetting.BRANCH_PREFIX to mapOf("" to text("forge/"))),
                met.had,
            )
            if (changesSince) {
                kiln.savedSettings.keep(PREFIX, text("later/"), NOW + 1000, by = KILN)
                kiln.emit(kiln.savedSettings.changed(PREFIX))
                runCurrent()
            }
            phone.undoMet("forge")
            assertEquals(text(if (changesSince) "later/" else "kiln/"), storage.value(PREFIX))
            assertEquals(emptyList<Met>(), phone.met.value)
        }
    }

    @Test
    fun aNoticeNamesTheSettingsAndNeverTheirValues() {
        val met = Met("forge", mapOf(FollowedSetting.BRANCH_PREFIX to mapOf("" to text("secret/"))))
        assertEquals("Met(forge, [BRANCH_PREFIX])", met.toString())
    }
}
