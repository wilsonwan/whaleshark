package io.github.wilsonwan.whaleshark

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationSentenceTest {
    private fun JsonObject.text(name: String) = get(name)?.jsonPrimitive?.contentOrNull

    @Test
    fun theExamplesOfTheDesktopAppReadTheSame() {
        val file = File(checkNotNull(System.getProperty("whaleshark.sentenceExamples")))
        val examples = Json.parseToJsonElement(file.readText()).jsonArray.map { it.jsonObject }
        assertTrue(examples.size > 50)
        for (example in examples) {
            val text = checkNotNull(example.text("text"))
            val reading = readSentence(text)
            assertEquals(
                text,
                example.text("words"),
                reading?.let { text.substring(it.start, it.end) },
            )
            assertEquals(text, example.text("days"), reading?.days?.joinToString(" "))
            assertEquals(text, example.text("times"), reading?.times?.joinToString(" "))
            assertEquals(text, example.text("minutes"), reading?.minutes?.toString())
            example.text("name")?.let { assertEquals(text, it, nameFrom(text, reading)) }
        }
    }

    @Test
    fun aNameStaysWithinItsLimitOnOneLine() {
        val long = nameFrom("🐋".repeat(80), null)
        assertEquals(60, long.codePointCount(0, long.length))
        assertEquals("Say what changed", nameFrom("\n\n  Say\twhat changed \r\nand why", null))
    }

    @Test
    fun onlyWholeSentencesNearTheStartAreRead() {
        val long = " and look at the code".repeat(60)
        assertNull(readSentence("Every day at 9:00, go on$long"))
        assertEquals(
            listOf("09:00"),
            readSentence("Every day at 9:00, go on. Look$long")?.times,
        )
    }

    private val written = "Every weekday at 8:30, tell me what changed"
    private val workdays = listOf("mon", "tue", "wed", "thu", "fri")

    private fun values(draft: AutomationDraft) = AutomationValues(draft, null, "UTC")

    @Test
    fun whatIsWrittenSetsDaysTimeAndNameUntilItIsTakenAway() {
        val values = values(AutomationDraft(prompt = written))
        assertEquals(workdays, values.time.days)
        assertEquals(listOf("08:30"), values.time.times)
        assertEquals("from what you wrote", values.timeNote)
        assertEquals("Tell me what changed", values.suggestedName)
        assertEquals(TimeDraft(TimeKind.DAILY, "UTC"), values(AutomationDraft()).time)
        val hourly = values(AutomationDraft(prompt = "Every hour, look at the queue"))
        assertEquals(TimeKind.EVERY, hourly.time.kind)
        assertEquals(60, hourly.time.minutes)
    }

    @Test
    fun whatWasSetByHandStaysAndTheRestStillFollowsTheWords() {
        val first = values(AutomationDraft(prompt = written))
        val timed = chooseTime(first, first.time.copy(times = listOf("07:15")))
        assertEquals(setOf(TimePart.CLOCK), timed.byHand)
        val mondays = values(timed.copy(prompt = "Every Monday at 10:00, tell me what changed"))
        assertEquals(listOf("mon"), mondays.time.days)
        assertEquals(listOf("07:15"), mondays.time.times)
        assertEquals("days from what you wrote", mondays.timeNote)
        val hourly = values(timed.copy(prompt = "Every hour, tell me what changed"))
        assertEquals(TimeKind.DAILY, hourly.time.kind)
        assertNull(hourly.timeNote)
        val once = chooseTime(first, first.time.choose(TimeKind.ONCE, 0))
        assertEquals(TimeKind.ONCE, values(once).time.kind)
        assertNull(values(once).timeNote)
    }
}
