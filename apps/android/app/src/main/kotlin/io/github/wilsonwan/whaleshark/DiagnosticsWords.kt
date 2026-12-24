package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToLong

internal val ReportRange.label
    get() =
        when (this) {
            ReportRange.DAY -> "24 hours"
            ReportRange.WEEK -> "7 days"
            ReportRange.UPDATE -> "Since the update"
        }

internal val TurnPart.label
    get() =
        when (this) {
            TurnPart.AGENT -> "The agent itself"
            TurnPart.TESTS -> "Tests"
            TurnPart.TOOLS -> "Other tools"
            TurnPart.FIRST -> "Until the first word"
            TurnPart.PERSON -> "Waited for you"
        }

internal fun decimal(value: Double) = "%.1f".format(Locale.ROOT, value)

/** Such as `120 ms`, `3.2 s`, `4 min 10 s` and `2 h 5 min`. */
internal fun took(ms: Double): String {
    if (ms < 1) return if (ms == 0.0) "0 ms" else "under 1 ms"
    if (ms < 999.5) return "${ms.roundToLong()} ms"
    if (ms < 9950) return "${decimal(ms / 1000)} s"
    val seconds = (ms / 1000).roundToLong()
    if (seconds < 60) return "$seconds s"
    if (seconds < 3600)
        return "${seconds / 60} min" + if (seconds % 60 > 0) " ${seconds % 60} s" else ""
    val minutes = (seconds / 60.0).roundToLong()
    return "${minutes / 60} h" + if (minutes % 60 > 0) " ${minutes % 60} min" else ""
}

/** Such as "Tests 4 min 10 s, Waited for you 21 min". */
internal fun PartTimes.words() =
    TurnPart.entries
        .mapNotNull { part ->
            this[part]?.takeIf { it > 0 }?.let { "${part.label} ${took(it)}" }
        }
        .joinToString()
        .ifEmpty { "Nothing" }

internal fun SlowerThing.words() =
    "$name${machine?.let { " on $it" }.orEmpty()} takes ${decimal(times)} times as long as before"

private const val ABOUT_SAME = 1.25

/** How the usual time was before, for a thing that is not among the findings. */
internal fun beforeWords(usual: Double, before: Double): String {
    val low = minOf(usual, before)
    val high = maxOf(usual, before)
    return if (high <= low * ABOUT_SAME || high < 1) "same" else "was ${took(before)}"
}

private const val WEEK_DAYS = 7

private fun times(count: Long) = if (count == 1L) "Once" else "$count times"

/** Says when something failed or became slower, in the time zone and the clock of the phone. */
internal class DiagnosticsWords(private val zone: ZoneId, hours24: Boolean) {
    private fun pattern(text: String) = DateTimeFormatter.ofPattern(text, Locale.ENGLISH)

    private val clock = pattern(if (hours24) "HH:mm" else "h:mm a")
    private val hour = pattern(if (hours24) "HH:mm" else "h a")
    private val weekday = pattern("EEEE")
    private val shortWeekday = pattern("EEE")
    private val date = pattern("d MMM")
    private val wholeDate = pattern("EEEE d MMM")

    private fun at(time: Long) = Instant.ofEpochMilli(time).atZone(zone)

    private fun day(time: Long, now: Long) =
        when (ChronoUnit.DAYS.between(at(time).toLocalDate(), at(now).toLocalDate())) {
            0L -> "today"
            1L -> "yesterday"
            in 2L..<WEEK_DAYS -> at(time).format(weekday)
            else -> at(time).format(date)
        }

    private fun onDay(time: Long, now: Long) =
        day(time, now).let { if (it == "today" || it == "yesterday") it else "on $it" }

    /** "at 14:02" today, otherwise "yesterday at 14:02" or "on Tuesday at 14:02". */
    private fun moment(time: Long, now: Long): String {
        val hour = "at ${at(time).format(clock)}"
        return onDay(time, now).let { if (it == "today") hour else "$it $hour" }
    }

    /** Such as "Tue 16:20". */
    fun shortMoment(time: Long): String =
        at(time).let { "${it.format(shortWeekday)} ${it.format(clock)}" }

    /** The name of a column where it is told on its own. */
    fun column(start: Long, hours: Boolean): String =
        if (hours) shortMoment(start) else at(start).format(wholeDate)

    /** The name under a column. With [many] of them a weekday would come twice. */
    fun shortColumn(start: Long, hours: Boolean, many: Boolean): String =
        at(start).format(if (hours) hour else if (many) date else shortWeekday)

    private fun line(finding: Finding.Failed, compared: Boolean, now: Long): String {
        val last = moment(finding.last, now)
        val once = finding.count == 1L
        return when {
            compared && finding.why == Finding.Why.NEW ->
                if (once) "New, $last" else "New since ${day(finding.first, now)}, last $last"
            compared && finding.why == Finding.Why.MORE ->
                (if (finding.before == 0L) "Never" else times(finding.before)) +
                    " in the 7 days before, last $last"
            once -> last.replaceFirstChar(Char::uppercase)
            else -> "First ${moment(finding.first, now)}, last $last"
        }
    }

    private fun line(finding: Finding.Slower, range: ReportRange, from: Long, now: Long): String {
        val since = finding.since ?: from
        val usual = took(finding.now)
        val was = "was ${took(finding.before)}"
        val earlier =
            if (range == ReportRange.UPDATE && since == from)
                "before the update ${onDay(from, now)}"
            else "in the 7 days before"
        return when {
            finding.part == Finding.Part.SLOW_END ->
                "1 in 20 takes longer than $usual, $was $earlier"
            since > from -> "Usually $usual since ${day(since, now)}, $was"
            else -> "Usually $usual, $was $earlier"
        }
    }

    /** The second line of a [finding] in [report]. */
    fun line(finding: Finding, range: ReportRange, report: DiagnosticsReport, now: Long) =
        when (finding) {
            is Finding.Slower -> line(finding, range, report.from, now)
            is Finding.Failed ->
                line(finding, report.compared, now) + finding.cause?.let { ". $it" }.orEmpty()
        }
}
