package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.saved.MAX_SNOOZE_MINUTES
import io.github.wilsonwan.whaleshark.saved.SnoozeDay
import io.github.wilsonwan.whaleshark.saved.SnoozeTime
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.TextStyle
import java.time.temporal.TemporalAdjusters
import java.util.Locale

private const val MINUTE = 60_000L
private val EVENING = LocalTime.of(17, 0)

/** The [minutes] in one of each unit. A day is 24 hours. */
internal enum class LengthUnit(val label: String, val minutes: Int) {
    MINUTES("Minutes", 1),
    HOURS("Hours", 60),
    DAYS("Days", 24 * 60),
}

/** A length is said in the largest unit that gives a whole number. */
internal val SnoozeTime.label: String
    get() =
        when (this) {
            is SnoozeTime.After -> {
                val unit = LengthUnit.entries.last { minutes % it.minutes == 0 }
                val count = minutes / unit.minutes
                val word = unit.label.lowercase().let { if (count == 1) it.dropLast(1) else it }
                "For $count $word"
            }
            is SnoozeTime.At ->
                when (day) {
                    SnoozeDay.TODAY -> if (time < EVENING) "Today" else "This evening"
                    SnoozeDay.TOMORROW -> "Tomorrow"
                    else -> checkNotNull(day.weekday).getDisplayName(TextStyle.FULL, Locale.ENGLISH)
                }
        }

internal val SnoozeTime.tag
    get() =
        when (this) {
            is SnoozeTime.After -> "snooze-after-$minutes"
            is SnoozeTime.At -> "snooze-${day.name.lowercase()}-$time"
        }

/** When a session snoozed [now] comes back, or null for a time of today that has passed. */
internal fun SnoozeTime.until(now: Long, zone: ZoneId): Long? =
    when (this) {
        is SnoozeTime.After -> now + minutes * MINUTE
        is SnoozeTime.At -> {
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            val date =
                when (day) {
                    SnoozeDay.TODAY -> today
                    SnoozeDay.TOMORROW -> today.plusDays(1)
                    else -> today.with(TemporalAdjusters.next(checkNotNull(day.weekday)))
                }
            date.atTime(time).atZone(zone).toInstant().toEpochMilli().takeIf { it > now }
        }
    }

internal data class SnoozeChoice(val time: SnoozeTime, val until: Long)

/** What a menu offers now: soonest first, each minute once, and nothing that has passed. */
internal fun List<SnoozeTime>.choices(now: Long, zone: ZoneId) = mapNotNull { time ->
    time.until(now, zone)?.let { SnoozeChoice(time, it) }
}
    .distinctBy { it.until / MINUTE }
    .sortedBy { it.until }

/** An hour from now, on a whole minute. */
internal fun inAnHour(now: Long) = (now + 61 * MINUTE - 1) / MINUTE * MINUTE

/** The time a person entered, or why it cannot be used. */
internal sealed interface OwnSnooze {
    data class Until(val at: Long) : OwnSnooze

    data class Refused(val why: String) : OwnSnooze
}

internal fun ownSnooze(at: Long, now: Long) =
    when {
        at <= now -> OwnSnooze.Refused("This time has passed. Choose a later one.")
        at > now + MAX_SNOOZE_MINUTES * MINUTE ->
            OwnSnooze.Refused("Choose a time in the next 365 days.")
        else -> OwnSnooze.Until(at)
    }

internal fun ownSnooze(count: String, unit: LengthUnit, now: Long): OwnSnooze {
    val whole = count.trim().takeIf { it.isNotEmpty() && it.all { digit -> digit in '0'..'9' } }
    if (whole == null || whole.all { it == '0' })
        return OwnSnooze.Refused("Enter a whole number from 1.")
    val longest = MAX_SNOOZE_MINUTES + 1L
    val length = (whole.toLongOrNull() ?: longest).coerceAtMost(longest)
    return ownSnooze(now + length * unit.minutes * MINUTE, now)
}
