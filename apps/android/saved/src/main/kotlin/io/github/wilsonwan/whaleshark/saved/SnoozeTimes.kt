package io.github.wilsonwan.whaleshark.saved

import java.time.DayOfWeek
import java.time.LocalTime
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val MAX_SNOOZE_TIMES = 12
const val MAX_SNOOZE_MINUTES = 525_600

/** An entry of the snooze menus. */
sealed interface SnoozeTime {
    data class After(val minutes: Int) : SnoozeTime

    data class At(val day: SnoozeDay, val time: LocalTime) : SnoozeTime
}

/** The [weekday] is null for a day that is named from today. */
enum class SnoozeDay(internal val word: String, val weekday: DayOfWeek? = null) {
    TODAY("today"),
    TOMORROW("tomorrow"),
    MONDAY("mon", DayOfWeek.MONDAY),
    TUESDAY("tue", DayOfWeek.TUESDAY),
    WEDNESDAY("wed", DayOfWeek.WEDNESDAY),
    THURSDAY("thu", DayOfWeek.THURSDAY),
    FRIDAY("fri", DayOfWeek.FRIDAY),
    SATURDAY("sat", DayOfWeek.SATURDAY),
    SUNDAY("sun", DayOfWeek.SUNDAY),
}

private val clock = Regex("(?:[01][0-9]|2[0-3]):[0-5][0-9]")

private fun readSnoozeTime(json: JsonElement): SnoozeTime? {
    val fields = json as? JsonObject ?: return null
    fun field(name: String) = fields[name] as? JsonPrimitive
    return when (fields.keys) {
        setOf("after") -> {
            val minutes = field("after")?.takeUnless { it.isString }?.content?.toDoubleOrNull()
            (1..MAX_SNOOZE_MINUTES)
                .takeIf { minutes != null && minutes % 1 == 0.0 && minutes.toInt() in it }
                ?.let { SnoozeTime.After(checkNotNull(minutes).toInt()) }
        }
        setOf("day", "at") -> {
            val day = SnoozeDay.entries.find { JsonPrimitive(it.word) == field("day") }
            val at = field("at")?.takeIf { it.isString && clock.matches(it.content) }
            if (day == null || at == null) null else SnoozeTime.At(day, LocalTime.parse(at.content))
        }
        else -> null
    }
}

private fun SnoozeTime.json() = buildJsonObject {
    when (this@json) {
        is SnoozeTime.After -> put("after", minutes)
        is SnoozeTime.At -> {
            put("day", day.word)
            put("at", "$time")
        }
    }
}

internal fun snoozeTimes(name: String, vararg initial: SnoozeTime) =
    Setting(
        name,
        initial.toList(),
        { json ->
            (json as? JsonArray)
                ?.takeIf { it.size <= MAX_SNOOZE_TIMES }
                ?.map(::readSnoozeTime)
                ?.takeIf { null !in it }
                ?.let { Known(it.filterNotNull()) }
        },
        { times -> JsonArray(times.map { it.json() }) },
    )
