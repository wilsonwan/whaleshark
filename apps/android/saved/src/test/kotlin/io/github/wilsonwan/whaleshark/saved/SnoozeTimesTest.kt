package io.github.wilsonwan.whaleshark.saved

import java.time.LocalTime
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SnoozeTimesTest {
    private val setting = Settings.snoozeTimes

    private fun read(json: String) = setting.read(Json.parseToJsonElement(json))?.value

    @Test
    fun bothKindsAreReadAndWrittenAsTheDesktopDoes() {
        val json =
            """[{"after":1},{"after":525600},{"day":"today","at":"00:00"},{"day":"sun","at":"23:59"}]"""
        val times =
            listOf(
                SnoozeTime.After(1),
                SnoozeTime.After(MAX_SNOOZE_MINUTES),
                SnoozeTime.At(SnoozeDay.TODAY, LocalTime.MIDNIGHT),
                SnoozeTime.At(SnoozeDay.SUNDAY, LocalTime.of(23, 59)),
            )
        assertEquals(times, read(json))
        assertEquals(Json.parseToJsonElement(json), setting.write(times))
        assertEquals(emptyList<SnoozeTime>(), read("[]"))
        assertEquals(setting.initial, setting.read(setting.write(setting.initial))?.value)
    }

    @Test
    fun oneEntryThatIsNotKnownLeavesTheWholeListUnread() {
        val good = """{"after":60}"""
        assertEquals(12, read("[${List(12) { good }.joinToString()}]")?.size)
        assertNull(read("[${List(13) { good }.joinToString()}]"))
        for (bad in
            listOf(
                """{"after":0}""",
                """{"after":525601}""",
                """{"after":1.5}""",
                """{"after":"60"}""",
                """{"after":60,"at":"09:00"}""",
                """{"day":"someday","at":"09:00"}""",
                """{"day":"mon"}""",
                """{"day":"mon","at":"24:00"}""",
                """{"day":"mon","at":"9:00"}""",
                """{"day":"mon","at":"09:60"}""",
                """{"day":"mon","at":"09:00","name":"Work"}""",
                "null",
                "60",
            )) assertNull(bad, read("[$good,$bad]"))
        assertNull(read(good))
    }
}
