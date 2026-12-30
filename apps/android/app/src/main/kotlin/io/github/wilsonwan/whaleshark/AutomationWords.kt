package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.RunOutcome
import io.github.wilsonwan.whaleshark.protocol.ScheduleTime
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.TemplateTime
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

private val weekdays = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")
private val weekend = setOf("sat", "sun")
private val periods = listOf(10_080 to "week", 1_440 to "day", 60 to "hour")
private const val NEAR_DAYS = 6L

internal fun List<String>.joined() =
    if (size < 2) joinToString() else dropLast(1).joinToString() + " and " + last()

/** An interval in words, such as "Every 15 minutes". */
internal fun every(minutes: Int): String {
    val (size, unit) = periods.find { minutes % it.first == 0 } ?: (1 to "minute")
    val count = minutes / size
    return if (count == 1) "Every $unit" else "Every $count ${unit}s"
}

private fun daysWords(chosen: List<String>): String {
    val days = weekdays.filter { it in chosen }
    return when {
        days.size == weekdays.size -> "Every day"
        days == weekdays - weekend -> "Weekdays"
        days.toSet() == weekend -> "Weekends"
        else -> days.joinToString { it.replaceFirstChar(Char::uppercase) }
    }
}

/** Says times in the time zone and the clock of the phone. */
internal class TimeWords(val zone: ZoneId, val hours24: Boolean) {
    private fun pattern(text: String) = DateTimeFormatter.ofPattern(text, Locale.ENGLISH)

    private val clock = pattern(if (hours24) "HH:mm" else "h:mm a")
    private val weekday = pattern("EEE")
    private val wholeWeekday = pattern("EEEE")
    private val date = pattern("EEE d MMM")
    private val shortDate = pattern("d MMM")
    private val wholeDate = pattern("d MMM yyyy")

    fun clock(time: String) =
        try {
            LocalTime.parse(time).format(clock)
        } catch (_: DateTimeParseException) {
            time
        }

    fun clock(time: LocalTime): String = time.format(clock)

    /** With the date and its year. */
    fun dated(at: Long): String = local(at).let { "${it.format(wholeDate)}, ${it.format(clock)}" }

    private fun local(at: Long) = Instant.ofEpochMilli(at).atZone(zone)

    fun full(at: Long) = local(at).let { "${it.format(date)} ${it.format(clock)}" }

    /** Without the date for a time in the next days, and without the day for one today. */
    fun day(at: Long, now: Long): String {
        val time = local(at)
        val today = local(now)
        return when {
            at < now || !time.isBefore(today.plusDays(NEAR_DAYS)) -> full(at)
            time.toLocalDate() == today.toLocalDate() -> time.format(clock)
            else -> "${time.format(weekday)} ${time.format(clock)}"
        }
    }

    /** The time a snooze ends: with the weekday for the next six days, and then with the date. */
    fun coming(at: Long, now: Long): String {
        val time = local(at)
        val day = time.toLocalDate()
        val today = local(now).toLocalDate()
        return when {
            day == today -> time.format(clock)
            day.isBefore(today.plusDays(NEAR_DAYS + 1)) ->
                "${time.format(weekday)} ${time.format(clock)}"
            else -> "${time.format(shortDate)} ${time.format(clock)}"
        }
    }

    /** A coming time after a word, such as "tomorrow, 07:00" or "Sun 20 Dec, 22:00". */
    fun next(at: Long, now: Long): String {
        val time = local(at)
        val day = time.toLocalDate()
        val today = local(now).toLocalDate()
        val name =
            when {
                day == today -> "today"
                day == today.plusDays(1) -> "tomorrow"
                day.isBefore(today.plusDays(NEAR_DAYS + 1)) -> time.format(wholeWeekday)
                else -> time.format(date)
            }
        return "$name, ${time.format(clock)}"
    }

    /** A coming time after a verb, such as "on Thursday at 09:00". */
    fun on(at: Long, now: Long): String {
        val time = local(at)
        val day = time.toLocalDate()
        val today = local(now).toLocalDate()
        val name =
            when {
                day == today -> ""
                day == today.plusDays(1) -> "tomorrow "
                day.isBefore(today.plusDays(NEAR_DAYS + 1)) -> "on ${time.format(wholeWeekday)} "
                else -> "on ${time.format(shortDate)} "
            }
        return "${name}at ${time.format(clock)}"
    }

    /** A time today without its date. */
    fun past(at: Long, now: Long): String {
        val time = local(at)
        val today = local(now).toLocalDate() == time.toLocalDate()
        return if (today) "Today ${time.format(clock)}" else full(at)
    }

    fun repeats(days: List<String>, times: List<String>) =
        "${daysWords(days)} at ${times.sorted().map(::clock).joined()}"

    fun time(time: ScheduleTime): String =
        when (time) {
            is ScheduleTime.Once -> "Once, ${full(time.at)}"
            is ScheduleTime.Every -> every(time.minutes)
            is ScheduleTime.Daily ->
                repeats(time.days, time.times) + if (sameZone(time.zone)) "" else " (${time.zone})"
            ScheduleTime.Unknown -> "At a time this version of the app does not know"
        }

    fun date(at: Long): String = local(at).format(date)

    fun date(day: LocalDate): String = day.format(date)

    fun hour(hour: Int): String =
        LocalTime.of(hour, 0).format(pattern(if (hours24) "HH" else "h a"))

    fun clock(at: Long): String = local(at).format(clock)

    fun template(time: TemplateTime): String =
        when (time) {
            is TemplateTime.Every -> every(time.minutes)
            is TemplateTime.Daily -> repeats(time.days, listOf(time.at))
            is TemplateTime.Tomorrow ->
                "Tomorrow at ${clock("%02d:00".format(Locale.ROOT, time.hour))}"
        }

    /** One zone can have two names, such as "Asia/Calcutta" and "Asia/Kolkata". */
    private fun sameZone(name: String) =
        try {
            name == zone.id || ZoneId.of(name).rules == zone.rules
        } catch (_: DateTimeException) {
            false
        }
}

private val span = Regex("[0-9]+[mhd]")

/** How long ago [at] was, for use inside a sentence. */
internal fun since(at: Long, now: Long) =
    ago(at, now).let { if (span.matches(it)) "$it ago" else it }

/** A null [color] is the muted text colour. */
internal class RunWords(val text: String, val color: ColorToken?)

internal fun RunOutcome.words(): RunWords =
    when (this) {
        RunOutcome.STARTING -> RunWords("Starting", ColorTokens.statusWorking)
        RunOutcome.STARTED -> RunWords("Started", null)
        RunOutcome.SENT -> RunWords("Sent", null)
        RunOutcome.SKIPPED -> RunWords("Skipped", null)
        RunOutcome.FAILED -> RunWords("Failed", ColorTokens.statusError)
        RunOutcome.MISSED -> RunWords("Missed", ColorTokens.statusError)
        RunOutcome.INTERRUPTED -> RunWords("Interrupted", null)
        RunOutcome.NO_WORK -> RunWords("No work", null)
        RunOutcome.UNKNOWN -> RunWords("Ran", null)
    }

internal val RunState.run
    get() =
        when (this) {
            RunState.NEEDS_YOU -> RunWords("Needs you", ColorTokens.statusApprBadgeFg)
            RunState.WORKING -> RunWords("Working", ColorTokens.statusWorking)
        }

/** A run that started a [session] says how that session goes now, with its subagents in [state]. */
internal fun RunOutcome.words(session: EntityData.Session?, state: RunState?): RunWords =
    if (this != RunOutcome.STARTED) words()
    else
        state?.run
            ?: when (session?.state) {
                SessionState.DONE -> RunWords("Done", null)
                SessionState.ERROR -> RunWords("Failed", ColorTokens.statusError)
                SessionState.STOPPED -> RunWords("Stopped", null)
                else -> words()
            }

internal const val FIRST_WORDS = "Make an automation that "

/** What the message to the agent says to make the automation of a form. */
internal fun agentMessage(values: AutomationValues, words: TimeWords): String = buildString {
    val name = values.name.trim()
    append(
        if (name.isEmpty()) "Make an automation.\n\n" else "Make an automation named “$name”.\n\n"
    )
    values.time.time()?.let { append("When: ${words.time(it)}\n") }
    append("Where: a new session in this folder")
    if (values.target.worktree == true) append(", in its own worktree")
    if (values.prompt.isNotBlank()) append("\n\nIt asks:\n${values.prompt.trim()}")
    if (values.script.isNotBlank()) {
        append("\n\nIt first runs this script, and starts only when the script ends with 0:\n\n")
        append("```sh\n${values.script.trimEnd()}\n```")
    }
}
