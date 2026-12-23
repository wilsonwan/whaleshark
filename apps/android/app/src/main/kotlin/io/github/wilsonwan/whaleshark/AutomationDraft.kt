package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.MAX_BRANCH_HINT
import io.github.wilsonwan.whaleshark.protocol.MAX_DAILY_TIMES
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_NAME
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_PROMPT
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_SCRIPT
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.SchedulePlan
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.ScheduleTime
import io.github.wilsonwan.whaleshark.protocol.json
import io.github.wilsonwan.whaleshark.protocol.next
import io.github.wilsonwan.whaleshark.protocol.scheduleDays
import io.github.wilsonwan.whaleshark.theme.AutomationTemplate
import io.github.wilsonwan.whaleshark.theme.TemplateTime
import java.security.MessageDigest
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.util.Locale

private const val MINUTE = 60_000L
private const val DAY = 1_440 * MINUTE
internal const val FURTHEST_DAYS = 366
private const val WEEK_MINUTES = 10_080
private const val SHORTEST_GAP = 15

internal enum class TimeKind {
    ONCE,
    EVERY,
    DAILY,
}

/** The time as typed. Each kind keeps its values while another one is chosen. */
internal data class TimeDraft(
    val kind: TimeKind,
    val zone: String,
    val at: Long? = null,
    val minutes: String = "60",
    val times: List<String> = listOf("09:00"),
    val days: List<String> = scheduleDays,
) {
    /** Null while something is missing or is not a number. */
    fun time(): ScheduleTime? =
        when (kind) {
            TimeKind.ONCE -> at?.let(ScheduleTime::Once)
            TimeKind.EVERY -> minutes.trim().toIntOrNull()?.let(ScheduleTime::Every)
            TimeKind.DAILY -> ScheduleTime.Daily(times, scheduleDays.filter { it in days }, zone)
        }

    fun choose(kind: TimeKind, now: Long) =
        copy(kind = kind, at = at ?: ((now + MINUTE - 1) / MINUTE + 60) * MINUTE)
}

internal fun ScheduleTime.draft(zone: String): TimeDraft =
    when (this) {
        is ScheduleTime.Once -> TimeDraft(TimeKind.ONCE, zone, at = at)
        is ScheduleTime.Every -> TimeDraft(TimeKind.EVERY, zone, minutes = "$minutes")
        is ScheduleTime.Daily -> TimeDraft(TimeKind.DAILY, this.zone, times = times, days = days)
        ScheduleTime.Unknown -> TimeDraft(TimeKind.EVERY, zone)
    }

/** Where it runs as chosen so far. What is null follows the computer. */
internal data class TargetDraft(
    val continues: Boolean = false,
    val session: String? = null,
    val project: String? = null,
    val agent: String? = null,
    val choice: ModelChoice = ModelChoice(),
    val mode: PermissionMode? = null,
    val worktree: Boolean? = null,
    val base: Base? = null,
    val hint: String = "",
)

private fun ScheduleTarget.draft() =
    when (this) {
        is ScheduleTarget.Same -> TargetDraft(continues = true, session = session)
        is ScheduleTarget.New ->
            TargetDraft(
                project = project,
                agent = agent,
                choice = ModelChoice(model, thinkingLevel, fast, ultracode),
                mode = mode,
                worktree = worktree != null,
                base = worktree?.base,
                hint = worktree?.hint.orEmpty(),
            )
        ScheduleTarget.Unknown -> TargetDraft()
    }

/**
 * What the person changed in the form of an automation. What is null is as in the saved one, or
 * empty in a new one.
 */
internal data class AutomationDraft(
    val name: String? = null,
    val prompt: String? = null,
    val time: TimeDraft? = null,
    val target: TargetDraft? = null,
    /** An empty script runs none. */
    val script: String? = null,
    val enabled: Boolean? = null,
    /** The [fingerprint] of the automation that the changes were made to. */
    val base: String? = null,
    /** Whether the person changed something. */
    val typed: Boolean = false,
    /** Whether a key in the text was not kept. */
    val hidden: Boolean = false,
)

/** The values the form shows: those of [draft], and under them those of [original]. */
internal class AutomationValues(
    val draft: AutomationDraft,
    val original: Schedule?,
    private val zone: String = ZoneId.systemDefault().id,
) {
    val name
        get() = draft.name ?: original?.name.orEmpty()

    val prompt
        get() = draft.prompt ?: original?.prompt.orEmpty()

    val script
        get() = draft.script ?: original?.script?.text.orEmpty()

    val enabled
        get() = draft.enabled ?: original?.enabled ?: false

    val time
        get() = draft.time ?: original?.time?.draft(zone) ?: TimeDraft(TimeKind.EVERY, zone)

    val target
        get() = draft.target ?: original?.target?.draft() ?: TargetDraft()

    /** With the untouched time and target exactly as they were read. */
    fun plan(target: ScheduleTarget?): SchedulePlan? {
        val time = if (draft.time == null && original != null) original.time else time.time()
        return SchedulePlan(
            name,
            enabled,
            prompt,
            time ?: return null,
            target ?: original?.target ?: return null,
            script.ifEmpty { null },
        )
    }
}

/** Tells whether two readings of an automation hold the same. */
internal fun Schedule.fingerprint(): String =
    if (!known) id
    else
        MessageDigest.getInstance("SHA-256")
            .digest(plan.json().toString().toByteArray())
            .joinToString("") { "%02x".format(Locale.ROOT, it) }

internal enum class AutomationField {
    NAME,
    PROMPT,
    WHEN,
    TARGET,
    SCRIPT,
}

internal data class AutomationProblem(val field: AutomationField, val message: String)

private fun String.within(max: Int) = codePointCount(0, length) in 1..max

private fun String.scalar() = indices.none { i ->
    when {
        this[i].isHighSurrogate() -> getOrNull(i + 1)?.isLowSurrogate() != true
        this[i].isLowSurrogate() -> getOrNull(i - 1)?.isHighSurrogate() != true
        else -> false
    }
}

private fun minutesOf(time: String) = LocalTime.parse(time).let { it.hour * 60 + it.minute }

private fun ScheduleTime.Daily.apart(): Boolean {
    val at =
        days
            .flatMap { day ->
                times.map { scheduleDays.indexOf(day) * (DAY / MINUTE).toInt() + minutesOf(it) }
            }
            .sorted()
    return at.isNotEmpty() &&
        (at + (at.first() + WEEK_MINUTES)).zipWithNext().all { (a, b) -> b - a >= SHORTEST_GAP }
}

private fun String.isZone() =
    try {
        ZoneId.of(this)
        true
    } catch (_: DateTimeException) {
        false
    }

private fun timeProblem(values: AutomationValues, now: Long): String? {
    val original = values.original
    val time =
        if (values.draft.time == null && original != null) original.time else values.time.time()
    val soonest = now + MINUTE
    return when (time) {
        is ScheduleTime.Once ->
            when {
                original?.enabled == false && values.enabled && time.at <= now ->
                    "This automation’s time has passed. Choose a future time before enabling it."
                time != original?.time && time.at !in soonest..now + FURTHEST_DAYS * DAY ->
                    "Choose a time 60 seconds to 366 days ahead."
                else -> null
            }
        is ScheduleTime.Every ->
            "Enter 15 to 10,080 whole minutes."
                .takeIf {
                    time.minutes !in SHORTEST_GAP..WEEK_MINUTES
                }
        is ScheduleTime.Daily ->
            when {
                !time.zone.isZone() -> "Choose a supported time zone."
                time.days.isEmpty() -> "Choose at least one day."
                time.times.size !in 1..MAX_DAILY_TIMES -> "Choose 1 to 24 times."
                !time.apart() -> "Choose times at least 15 minutes apart."
                else -> null
            }
        null ->
            if (values.time.kind == TimeKind.EVERY) "Enter 15 to 10,080 whole minutes."
            else "Choose a date and time."
        ScheduleTime.Unknown -> "Choose a date and time."
    }
}

/** The first thing the server would refuse, apart from the target. */
internal fun automationProblem(values: AutomationValues, now: Long): AutomationProblem? {
    val prompt = values.prompt
    val name = values.name
    val script = values.script
    return when {
        prompt.isBlank() || !prompt.within(MAX_SCHEDULE_PROMPT) ->
            AutomationProblem(
                AutomationField.PROMPT,
                if (prompt.isBlank()) "Enter a message."
                else "The message can have at most 8,000 characters.",
            )
        timeProblem(values, now) != null ->
            AutomationProblem(AutomationField.WHEN, checkNotNull(timeProblem(values, now)))
        !values.target.continues && values.target.hint.length > MAX_BRANCH_HINT ->
            AutomationProblem(
                AutomationField.TARGET,
                "The branch hint can have at most 500 characters.",
            )
        !name.within(MAX_SCHEDULE_NAME) || name.any(Char::isISOControl) ->
            AutomationProblem(
                AutomationField.NAME,
                if (name.isEmpty()) "Enter a name."
                else "The name can have at most 60 characters, on one line.",
            )
        script.isNotEmpty() &&
            (!script.within(MAX_SCHEDULE_SCRIPT) || '\u0000' in script || !script.scalar()) ->
            AutomationProblem(
                AutomationField.SCRIPT,
                "The script can have at most 16,384 characters.",
            )
        else -> null
    }
}

/** The next three times in words, or null while the time is not complete. */
internal fun nextWords(time: TimeDraft, words: TimeWords, now: Long): String? =
    try {
        time
            .time()
            ?.takeUnless { it is ScheduleTime.Every && it.minutes !in SHORTEST_GAP..WEEK_MINUTES }
            ?.next(now, 3)
            ?.takeIf { it.isNotEmpty() }
            ?.joinToString(prefix = "Next: ") { words.day(it, now) }
    } catch (_: DateTimeException) {
        null
    }

private const val COPY = " (copy)"

/** The form of a new automation with the values of this one, turned off. */
internal fun Schedule.copyDraft(zone: ZoneId): AutomationDraft {
    val kept = MAX_SCHEDULE_NAME - COPY.length
    val end = if (name.within(kept)) name.length else name.offsetByCodePoints(0, kept)
    return AutomationDraft(
        name.take(end) + COPY,
        prompt,
        time.draft(zone.id),
        target.draft(),
        script?.text,
        enabled = false,
    )
}

/** The form with the values of the template filled in. */
internal fun AutomationTemplate.draft(now: Long, zone: ZoneId): AutomationDraft {
    val id = zone.id
    val time =
        when (val time = time) {
            is TemplateTime.Every -> TimeDraft(TimeKind.EVERY, id, minutes = "${time.minutes}")
            is TemplateTime.Daily ->
                TimeDraft(TimeKind.DAILY, id, times = listOf(time.at), days = time.days)
            is TemplateTime.Tomorrow -> {
                val day = Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1)
                val at = day.atTime(time.hour, 0).atZone(zone).toInstant().toEpochMilli()
                TimeDraft(TimeKind.ONCE, id, at = at)
            }
        }
    return AutomationDraft(
        name,
        prompt,
        time,
        TargetDraft(continues = continues, worktree = worktree),
        script,
    )
}
