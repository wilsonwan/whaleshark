package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.MAX_BRANCH_HINT
import io.github.wilsonwan.whaleshark.protocol.MAX_DAILY_TIMES
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_NAME
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_PROMPT
import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_SCRIPT
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleDelivery
import io.github.wilsonwan.whaleshark.protocol.SchedulePlan
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.ScheduleTime
import io.github.wilsonwan.whaleshark.protocol.json
import io.github.wilsonwan.whaleshark.protocol.next
import io.github.wilsonwan.whaleshark.protocol.same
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
    val minutes: Int = USUAL_MINUTES,
    val times: List<String> = listOf("09:00"),
    val days: List<String> = scheduleDays,
) {
    /** Null while something is missing. */
    fun time(): ScheduleTime? =
        when (kind) {
            TimeKind.ONCE -> at?.let(ScheduleTime::Once)
            TimeKind.EVERY -> ScheduleTime.Every(minutes)
            TimeKind.DAILY -> ScheduleTime.Daily(times, scheduleDays.filter { it in days }, zone)
        }

    fun choose(kind: TimeKind, now: Long) =
        copy(kind = kind, at = at ?: ((now + MINUTE - 1) / MINUTE + 60) * MINUTE)

    companion object {
        const val USUAL_MINUTES = 60
    }
}

internal fun ScheduleTime.draft(zone: String): TimeDraft =
    when (this) {
        is ScheduleTime.Once -> TimeDraft(TimeKind.ONCE, zone, at = at)
        is ScheduleTime.Every -> TimeDraft(TimeKind.EVERY, zone, minutes = minutes)
        is ScheduleTime.Daily -> TimeDraft(TimeKind.DAILY, this.zone, times = times, days = days)
        ScheduleTime.Unknown -> TimeDraft(TimeKind.DAILY, zone)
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
    /** Whether each run in the one session starts with a new agent. */
    val fresh: Boolean = false,
    /**
     * Whether the message joins a running turn. It stays while [fresh] makes it count for nothing.
     */
    val joins: Boolean = false,
)

private fun TargetDraft.merge(before: TargetDraft, latest: TargetDraft): TargetDraft {
    fun <T> keep(mine: T, old: T, current: T) = if (mine == old) current else mine
    return TargetDraft(
        continues = keep(continues, before.continues, latest.continues),
        session = keep(session, before.session, latest.session),
        project = keep(project, before.project, latest.project),
        agent = keep(agent, before.agent, latest.agent),
        choice =
            ModelChoice(
                keep(choice.model, before.choice.model, latest.choice.model),
                keep(choice.level, before.choice.level, latest.choice.level),
                keep(choice.fast, before.choice.fast, latest.choice.fast),
                keep(choice.ultracode, before.choice.ultracode, latest.choice.ultracode),
            ),
        mode = keep(mode, before.mode, latest.mode),
        worktree = keep(worktree, before.worktree, latest.worktree),
        base =
            if (base is Base.Remote && before.base is Base.Remote && base.same(before.base)) {
                val branch = latest.base
                if (branch is Base.Remote)
                    branch.copy(fetch = keep(base.fetch, before.base.fetch, branch.fetch))
                else branch
            } else keep(base, before.base, latest.base),
        hint = keep(hint, before.hint, latest.hint),
        fresh = keep(fresh, before.fresh, latest.fresh),
        joins = keep(joins, before.joins, latest.joins),
    )
}

private fun ScheduleTarget.draft() =
    when (this) {
        is ScheduleTarget.Same ->
            TargetDraft(
                continues = true,
                session = session,
                fresh = delivery == ScheduleDelivery.FRESH,
                joins = delivery == ScheduleDelivery.STEER,
            )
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
    /** Without what was read from the message. */
    val time: TimeDraft? = null,
    /** What of the time the message does not change any more. */
    val byHand: Set<TimePart> = emptySet(),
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
    val targetBefore: TargetDraft? = null,
    val zoneChosen: Boolean? = null,
) {
    private fun beforeFolderChange(latest: Schedule): TargetDraft? {
        val folder = target?.project ?: return null
        val new = latest.target as? ScheduleTarget.New ?: return null
        val previous = latest.copy(target = new.copy(project = folder))
        return previous.target.draft().takeIf { previous.fingerprint() == base }
    }

    fun keepChanges(latest: Schedule): AutomationDraft {
        val current = latest.target.draft()
        val before = targetBefore ?: beforeFolderChange(latest)
        val merged = if (target == null || before == null) target else target.merge(before, current)
        val daily = latest.time as? ScheduleTime.Daily
        val kept =
            if (daily != null && time?.kind == TimeKind.DAILY)
                time.copy(
                    zone = if (zoneChosen == false) daily.zone else time.zone,
                    times = if (TimePart.CLOCK in byHand) time.times else daily.times,
                    days = if (TimePart.WHEN in byHand) time.days else daily.days,
                )
            else time
        return copy(
            base = latest.fingerprint(),
            time = kept,
            target = merged,
            targetBefore = current.takeIf { target != null },
        )
    }
}

/** The values the form shows: those of [draft], and under them those of [original]. */
internal class AutomationValues(
    val draft: AutomationDraft,
    val original: Schedule?,
    private val zone: String = ZoneId.systemDefault().id,
) {
    val name
        get() = draft.name ?: original?.name.orEmpty()

    private val written by lazy { if (original == null) readSentence(prompt) else null }

    /** The name that it gets when the person gives none. */
    val suggestedName by lazy { nameFrom(prompt, written) }

    val prompt
        get() = draft.prompt ?: original?.prompt.orEmpty()

    val script
        get() = draft.script ?: original?.script?.text.orEmpty()

    val enabled
        get() = draft.enabled ?: original?.enabled ?: true

    /** The time without what was read from the message. */
    val unwrittenTime
        get() = draft.time ?: original?.time?.draft(zone) ?: TimeDraft(TimeKind.DAILY, zone)

    private val readTime by lazy { unwrittenTime.with(written, draft.byHand) }

    val time
        get() = readTime.time

    /** Says what of [time] is from the message, or null. */
    val timeNote
        get() = readTime.note

    val target
        get() = draft.target ?: original?.target?.draft() ?: TargetDraft()

    /** With the untouched time and target exactly as they were read. */
    fun plan(target: ScheduleTarget?): SchedulePlan? {
        val time = if (draft.time == null && original != null) original.time else time.time()
        return SchedulePlan(
            name.ifBlank { suggestedName },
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

internal fun String.within(max: Int) = codePointCount(0, length) in 1..max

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
            "Choose 15 minutes to a week."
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
        null,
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
        name.isNotBlank() && (!name.within(MAX_SCHEDULE_NAME) || name.any(Char::isISOControl)) ->
            AutomationProblem(
                AutomationField.NAME,
                "The name can have at most 60 characters, on one line.",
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

/** The next time in words, or null while the time is not complete. */
internal fun AutomationValues.nextWords(words: TimeWords, now: Long): String? =
    try {
        time
            .time()
            ?.takeUnless { it is ScheduleTime.Every && it.minutes !in SHORTEST_GAP..WEEK_MINUTES }
            ?.let { time ->
                val saved = original?.takeIf { it.enabled && it.time == time }
                val due = if (time is ScheduleTime.Every) saved?.nextDueAt else null
                due ?: time.next(now, 1).firstOrNull()
            }
            ?.let { "Next: ${words.next(it, now)}" }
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
        TimePart.entries.toSet(),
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
            is TemplateTime.Every -> TimeDraft(TimeKind.EVERY, id, minutes = time.minutes)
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
        target = TargetDraft(continues = continues, worktree = worktree),
        script = script,
        enabled = false,
    )
}
