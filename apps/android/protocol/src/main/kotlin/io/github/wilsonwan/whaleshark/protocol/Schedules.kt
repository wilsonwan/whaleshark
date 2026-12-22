package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers whose automations this app can read and change. */
const val SCHEDULES = "schedule-checks"

/** Feature under which the server also sends notices about failed automations. */
const val AUTOMATION_NOTICES = "automation-notifications"

const val MAX_SCHEDULE_RUNS = 200

private const val MAX_SCHEDULE_NAME = 60
private const val MAX_SCHEDULE_PROMPT = 8_000
private const val MAX_SCHEDULE_SCRIPT = 16_384
private const val MAX_SCHEDULE_REASON = 500
private const val MAX_ZONE_LENGTH = 64
private const val MAX_RUN_OUTPUT = 2_048
private const val MAX_DAILY_TIMES = 24
private const val DAYS_IN_WEEK = 7

private val scheduleId = Regex("[A-Za-z0-9_-]{22}")

/** An outcome this version does not know is read as [UNKNOWN]. */
enum class RunOutcome(val wire: String) {
    STARTING("starting"),
    STARTED("started"),
    SENT("sent"),
    SKIPPED("skipped"),
    FAILED("failed"),
    MISSED("missed"),
    INTERRUPTED("interrupted"),
    NO_WORK("no-work"),
    UNKNOWN(""),
}

/** [at] is in milliseconds since the epoch. */
data class LastRun(val outcome: RunOutcome, val at: Long)

/** When an automation runs. */
sealed interface ScheduleTime {
    /** [at] is in milliseconds since the epoch. */
    data class Once(val at: Long) : ScheduleTime

    data class Every(val minutes: Int) : ScheduleTime

    /** [times] are like `09:30` in the time zone [zone], and [days] from `mon` to `sun`. */
    data class Daily(val times: List<String>, val days: List<String>, val zone: String) :
        ScheduleTime

    /** A kind this version does not know. */
    data object Unknown : ScheduleTime
}

/** Which session an automation writes to. */
sealed interface ScheduleTarget {
    data class Same(val session: String) : ScheduleTarget

    data class New(
        val project: String,
        val agent: String,
        val model: String?,
        val thinkingLevel: String?,
        val worktree: Boolean,
    ) : ScheduleTarget

    /** A kind this version does not know. */
    data object Unknown : ScheduleTarget
}

/** [approved] is false only where an older server waits for an approval before it runs [text]. */
data class ScheduleScript(val text: String, val approved: Boolean)

/**
 * All times are in milliseconds since the epoch. [madeBy] is the session whose agent made the
 * automation, and null when the person did.
 */
data class Schedule(
    val id: String,
    val name: String,
    val enabled: Boolean,
    val prompt: String,
    val time: ScheduleTime,
    val target: ScheduleTarget,
    val script: ScheduleScript?,
    val madeBy: String?,
    val nextDueAt: Long?,
    val updatedAt: Long,
    val disabledReason: String?,
)

/** [startedAt] is in milliseconds since the epoch. [output] is what the script wrote. */
data class ScheduleRun(
    val id: String,
    val schedule: String,
    val startedAt: Long,
    val outcome: RunOutcome,
    val session: String?,
    val reason: String?,
    val manual: Boolean,
    val output: String?,
    val outputCut: Boolean,
)

/** [runs] are the newest first. With [more], there are runs before the last one. */
data class ScheduleRuns(val runs: List<ScheduleRun>, val more: Boolean)

private fun Fields.scheduleId(key: String) =
    string(key).also { if (!scheduleId.matches(it)) invalid(at(key), "expected an automation id") }

private fun Fields.outcome() =
    string("outcome").let { word ->
        RunOutcome.entries.find { it.wire == word } ?: RunOutcome.UNKNOWN
    }

private fun reason(value: JsonElement, path: String) = readText(value, path, MAX_SCHEDULE_REASON)

private fun entity(value: JsonElement, path: String) =
    readText(value, path, Limits.MAX_ENTITY_ID_LENGTH)

internal fun readScheduleData(data: Fields): EntityData {
    if ("removed" in data.json && data.boolean("removed")) return EntityData.RemovedSchedule
    return EntityData.Schedule(
        data.boolean("enabled"),
        data.nullable("nextDueAt", ::readCount),
        data.count("updatedAt"),
        data.nullable("lastRun") { value, path ->
            val run = Fields(readObject(value, path), path)
            LastRun(run.outcome(), run.count("at"))
        },
    )
}

private fun Fields.words(key: String, max: Int, longest: Int): List<String> {
    val values = array(key)
    if (values.size !in 1..max) invalid(at(key), "expected 1 to $max entries")
    return values.mapIndexed { index, value -> readText(value, "${at(key)}[$index]", longest) }
}

private fun readTime(trigger: Fields): ScheduleTime {
    if (trigger.string("kind") != "time") return ScheduleTime.Unknown
    val time = trigger.fields("time")
    return when (time.string("kind")) {
        "once" -> ScheduleTime.Once(time.count("at"))
        "every" -> {
            val minutes = time.count("minutes")
            if (minutes !in 1..Int.MAX_VALUE) invalid(time.at("minutes"), "expected minutes")
            ScheduleTime.Every(minutes.toInt())
        }
        "daily" ->
            ScheduleTime.Daily(
                time.words("times", MAX_DAILY_TIMES, "00:00".length),
                time.words("days", DAYS_IN_WEEK, "mon".length),
                time.text("zone", MAX_ZONE_LENGTH),
            )
        else -> ScheduleTime.Unknown
    }
}

private fun readTarget(target: Fields): ScheduleTarget =
    when (target.string("kind")) {
        "self" -> ScheduleTarget.Same(entity(target.required("session"), target.at("session")))
        "new" ->
            ScheduleTarget.New(
                entity(target.required("project"), target.at("project")),
                target.text("agent", Limits.MAX_AGENT_ID_LENGTH),
                target.nullable("model", ::readModelId),
                target.nullable("thinkingLevel", ::readLevelId),
                target.nullable("worktree", ::readObject) != null,
            )
        else -> ScheduleTarget.Unknown
    }

internal fun readSchedule(f: Fields): Schedule {
    val creator = f.fields("createdBy")
    return Schedule(
        f.scheduleId("id"),
        f.text("name", MAX_SCHEDULE_NAME),
        f.boolean("enabled"),
        f.text("prompt", MAX_SCHEDULE_PROMPT),
        readTime(f.fields("trigger")),
        readTarget(f.fields("target")),
        f.nullable("check") { value, path ->
            val check = Fields(readObject(value, path), path)
            ScheduleScript(check.text("script", MAX_SCHEDULE_SCRIPT), check.boolean("approved"))
        },
        creator.nullable("session", ::entity),
        f.nullable("nextDueAt", ::readCount),
        f.count("updatedAt"),
        f.nullable("disabledReason", ::reason),
    )
}

internal fun readScheduleRun(f: Fields) =
    ScheduleRun(
        f.scheduleId("id"),
        f.scheduleId("schedule"),
        f.count("startedAt"),
        f.outcome(),
        f.nullable("session", ::entity),
        f.nullable("reason", ::reason),
        f.boolean("manual"),
        f.optional("output") { value, path ->
            readString(value, path).also {
                if (it.length > MAX_RUN_OUTPUT) invalid(path, "output too long")
            }
        },
        "outputCut" in f.json && f.boolean("outputCut"),
    )

internal fun readScheduleRuns(f: Fields) =
    ScheduleRuns(
        f.listKept("runs", MAX_SCHEDULE_RUNS, ::readScheduleRun),
        f.boolean("more"),
    )

private fun key(id: String) = buildJsonObject { put("id", id.also { require(isScheduleId(it)) }) }

fun isScheduleId(id: String) = scheduleId.matches(id)

fun getSchedule(id: String) = SessionCall(SessionMethods.schedule, key(id))

/** The runs before the run [before], or the newest ones. */
fun listScheduleRuns(id: String, before: String? = null, limit: Int = 50) =
    SessionCall(
        SessionMethods.scheduleRuns,
        buildJsonObject {
            require(limit in 1..MAX_SCHEDULE_RUNS)
            key(id).forEach(::put)
            if (before != null) put("before", before)
            put("limit", limit)
        },
    )

fun runScheduleNow(id: String) = SessionCall(SessionMethods.runSchedule, key(id))

fun turnSchedule(id: String, on: Boolean) =
    SessionCall(
        SessionMethods.updateSchedule,
        buildJsonObject {
            key(id).forEach(::put)
            put("enabled", on)
        },
    )

fun deleteSchedule(id: String) = SessionCall(SessionMethods.deleteSchedule, key(id))
