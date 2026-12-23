package io.github.wilsonwan.whaleshark.protocol

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId

private const val MINUTE = 60_000L
private const val WEEK_DAYS = 7L

/**
 * Up to [count] times after [now] at which an automation would be due, the earliest first, as the
 * server works them out. A time that the clock skips is due when the clock goes on, and one that it
 * shows twice is due the first time. Throws a DateTimeException for an unknown zone or time.
 */
fun ScheduleTime.next(now: Long, count: Int): List<Long> =
    when (this) {
        is ScheduleTime.Once -> listOf(at).filter { it > now }
        is ScheduleTime.Every -> List(count) { now + (it + 1) * minutes * MINUTE }
        is ScheduleTime.Daily -> nextDaily(now, count)
        ScheduleTime.Unknown -> emptyList()
    }

private fun ScheduleTime.Daily.nextDaily(now: Long, count: Int): List<Long> {
    val rules = ZoneId.of(zone).rules
    val clocks = times.map(LocalTime::parse).sorted()
    val today = Instant.ofEpochMilli(now).atZone(ZoneId.of(zone)).toLocalDate()
    return generateSequence(today) { it.plusDays(1) }
        .take(((count + 1) * WEEK_DAYS + 1).toInt())
        .filter { scheduleDays[it.dayOfWeek.ordinal] in days }
        .flatMap { date -> clocks.map(date::atTime) }
        .map { local ->
            val gap = rules.getTransition(local)?.takeIf { it.isGap }
            gap?.instant ?: local.toInstant(rules.getValidOffsets(local).first())
        }
        .map(Instant::toEpochMilli)
        .filter { it > now }
        .distinct()
        .take(count)
        .toList()
}
