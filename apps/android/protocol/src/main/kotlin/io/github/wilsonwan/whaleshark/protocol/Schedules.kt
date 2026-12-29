package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** Feature of servers whose automations this app can read and change. */
const val SCHEDULES = "schedule-checks"

/** Feature under which the server also sends notices about failed automations. */
const val AUTOMATION_NOTICES = "automation-notifications"

const val MAX_SCHEDULE_RUNS = 200

const val MAX_SCHEDULE_NAME = 60
const val MAX_SCHEDULE_PROMPT = 8_000
const val MAX_SCHEDULE_SCRIPT = 16_384
const val MAX_BRANCH_HINT = 500

/** From Monday, as an automation names them. */
val scheduleDays = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")

private const val MAX_SCHEDULE_REASON = 500
private const val MAX_DAY_LENGTH = 32
private const val MAX_ZONE_LENGTH = 64
private const val MAX_RUN_OUTPUT = 2_048
const val MAX_DAILY_TIMES = 24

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

/** The [hint] is about the name of the new branch. */
data class ScheduleWorktree(val base: Base, val hint: String? = null)

/**
 * How an automation writes to a session that is there. It waits for the end of a turn otherwise.
 */
enum class ScheduleDelivery(val wire: String) {
    /** Only sent, to take back another one. A reading without one means the same. */
    QUEUE("queue"),
    STEER("steer"),
    FRESH("fresh"),
}

/** Which session an automation writes to. */
sealed interface ScheduleTarget {
    /** Null [delivery] waits. */
    data class Same(val session: String, val delivery: ScheduleDelivery? = null) : ScheduleTarget

    /** A null [mode] is the default of the computer, and a null [worktree] the project's folder. */
    data class New(
        val project: String,
        val agent: String,
        val model: String? = null,
        val thinkingLevel: String? = null,
        val worktree: ScheduleWorktree? = null,
        val mode: PermissionMode? = null,
        val fast: Boolean = false,
        val ultracode: Boolean = false,
    ) : ScheduleTarget

    /** A kind this version does not know. */
    data object Unknown : ScheduleTarget
}

/** [approved] is false only where an older server waits for an approval before it runs [text]. */
data class ScheduleScript(val text: String, val approved: Boolean)

/** What a person decides about an automation. */
data class SchedulePlan(
    val name: String,
    val enabled: Boolean,
    val prompt: String,
    val time: ScheduleTime,
    val target: ScheduleTarget,
    val script: String?,
)

/**
 * All times are in milliseconds since the epoch. [madeBy] is the session whose agent made the
 * automation, and null when the person did. Without [known], it has something that this version
 * does not know and would lose.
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
    val known: Boolean = true,
) {
    val plan
        get() = SchedulePlan(name, enabled, prompt, time, target, script?.text)
}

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
    string(key).also { if (!randomId.matches(it)) invalid(at(key), "expected an automation id") }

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
                time.words("days", scheduleDays.size, MAX_DAY_LENGTH),
                time.text("zone", MAX_ZONE_LENGTH),
            )
        else -> ScheduleTime.Unknown
    }
}

private fun Fields.flag(key: String) = key in json && boolean(key)

private fun Fields.mode() =
    nullable("mode", ::readString)?.let { word -> PermissionMode.entries.find { it.wire == word } }

private val baseKinds = setOf("current", "local", "remote")

/** A base of a kind this version does not know is read as the current one. */
private fun readWorktree(f: Fields): ScheduleWorktree {
    val base = f.fields("base")
    return ScheduleWorktree(
        if (base.string("kind") in baseKinds) readBase(base) else Base.Current,
        f.nullable("hint") { value, path -> readText(value, path, MAX_BRANCH_HINT) },
    )
}

private val scheduleKeys =
    setOf(
        "id",
        "name",
        "enabled",
        "prompt",
        "trigger",
        "target",
        "check",
        "createdBy",
        "modeCap",
        "nextDueAt",
        "createdAt",
        "updatedAt",
        "disabledReason",
    )
private val timeKeys = setOf("kind", "at", "minutes", "times", "days", "zone")
private val targetKeys =
    setOf(
        "kind",
        "session",
        "delivery",
        "project",
        "agent",
        "mode",
        "model",
        "thinkingLevel",
        "fast",
        "ultracode",
        "worktree",
    )
private val baseKeys = setOf("kind", "branch", "remote", "fetch")

private fun Fields.only(keys: Set<String>) = keys.containsAll(json.keys)

/** Whether the app can send every part of the automation back as it is. */
private fun Fields.known(time: ScheduleTime, target: ScheduleTarget): Boolean {
    if (time == ScheduleTime.Unknown || target == ScheduleTarget.Unknown) return false
    val trigger = fields("trigger")
    val place = fields("target")
    val worktree =
        place.nullable("worktree") { value, path ->
            Fields(readObject(value, path), path)
        }
    return only(scheduleKeys) &&
        trigger.only(setOf("kind", "time")) &&
        trigger.fields("time").only(timeKeys) &&
        (time !is ScheduleTime.Daily || scheduleDays.containsAll(time.days)) &&
        place.only(targetKeys) &&
        (place.nullable("mode", ::readString) == null || place.mode() != null) &&
        (worktree == null ||
            worktree.only(setOf("base", "hint")) &&
                worktree.fields("base").only(baseKeys) &&
                worktree.fields("base").string("kind") in baseKinds)
}

private fun readSame(target: Fields): ScheduleTarget {
    val session = entity(target.required("session"), target.at("session"))
    val wire = target.nullable("delivery", ::readString) ?: return ScheduleTarget.Same(session)
    val delivery =
        ScheduleDelivery.entries.find { it.wire == wire } ?: return ScheduleTarget.Unknown
    return ScheduleTarget.Same(session, delivery.takeUnless { it == ScheduleDelivery.QUEUE })
}

private fun readTarget(target: Fields): ScheduleTarget =
    when (target.string("kind")) {
        "self" -> readSame(target)
        "new" ->
            ScheduleTarget.New(
                entity(target.required("project"), target.at("project")),
                target.text("agent", Limits.MAX_AGENT_ID_LENGTH),
                target.nullable("model", ::readModelId),
                target.nullable("thinkingLevel", ::readLevelId),
                target.nullable("worktree") { value, path ->
                    readWorktree(Fields(readObject(value, path), path))
                },
                target.mode(),
                target.flag("fast"),
                target.flag("ultracode"),
            )
        else -> ScheduleTarget.Unknown
    }

internal fun readSchedule(f: Fields): Schedule {
    val creator = f.fields("createdBy")
    val time = readTime(f.fields("trigger"))
    val target = readTarget(f.fields("target"))
    return Schedule(
        f.scheduleId("id"),
        f.text("name", MAX_SCHEDULE_NAME),
        f.boolean("enabled"),
        f.text("prompt", MAX_SCHEDULE_PROMPT),
        time,
        target,
        f.nullable("check") { value, path ->
            val check = Fields(readObject(value, path), path)
            ScheduleScript(check.text("script", MAX_SCHEDULE_SCRIPT), check.boolean("approved"))
        },
        creator.nullable("session", ::entity),
        f.nullable("nextDueAt", ::readCount),
        f.count("updatedAt"),
        f.nullable("disabledReason", ::reason),
        f.known(time, target),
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

fun isScheduleId(id: String) = randomId.matches(id)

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

private fun ScheduleTime.json() = buildJsonObject {
    when (val time = this@json) {
        is ScheduleTime.Once -> {
            put("kind", "once")
            put("at", time.at)
        }
        is ScheduleTime.Every -> {
            put("kind", "every")
            put("minutes", time.minutes)
        }
        is ScheduleTime.Daily -> {
            put("kind", "daily")
            putJsonArray("times") { time.times.forEach(::add) }
            putJsonArray("days") { time.days.forEach(::add) }
            put("zone", time.zone)
        }
        ScheduleTime.Unknown -> throw IllegalArgumentException("An unknown time cannot be sent")
    }
}

private fun ScheduleTarget.json() = buildJsonObject {
    when (val target = this@json) {
        is ScheduleTarget.Same -> {
            put("kind", "self")
            put("session", entityId(target.session))
            target.delivery?.let { put("delivery", it.wire) }
        }
        is ScheduleTarget.New -> {
            put("kind", "new")
            put("project", entityId(target.project))
            put("agent", target.agent)
            target.mode?.let { put("mode", it.wire) }
            target.model?.let { put("model", it) }
            target.thinkingLevel?.let { put("thinkingLevel", it) }
            if (target.fast) put("fast", true)
            if (target.ultracode) put("ultracode", true)
            target.worktree?.let { worktree ->
                putJsonObject("worktree") {
                    put("base", worktree.base.json())
                    worktree.hint?.let { put("hint", it) }
                }
            }
        }
        ScheduleTarget.Unknown -> throw IllegalArgumentException("An unknown target cannot be sent")
    }
}

private fun ScheduleTime.trigger() = buildJsonObject {
    put("kind", "time")
    put("time", json())
}

/** The parameters of a call. It throws for a time or a target of an unknown kind. */
fun SchedulePlan.json(): JsonObject = buildJsonObject {
    put("name", name)
    put("enabled", enabled)
    put("prompt", prompt)
    put("trigger", time.trigger())
    put("target", target.json())
    put("script", script)
}

fun createSchedule(plan: SchedulePlan) = SessionCall(SessionMethods.createSchedule, plan.json())

/**
 * Sends what differs from [from]. A server that knows `ifUpdatedAt` refuses with `conflict` when
 * the automation is no longer as it was read; an older one does not look. Null without a
 * difference.
 */
fun changeSchedule(from: Schedule, plan: SchedulePlan): SessionCall<Schedule>? {
    val before = from.plan.json()
    val waits = ScheduleTarget.Same((from.target as? ScheduleTarget.Same)?.session.orEmpty())
    val same = from.target == waits && plan.target == waits.copy(delivery = ScheduleDelivery.QUEUE)
    val next = if (same) plan.copy(target = waits) else plan
    val changes = next.json().filter { (key, value) -> before[key] != value }
    if (changes.isEmpty()) return null
    return SessionCall(
        SessionMethods.updateSchedule,
        buildJsonObject {
            key(from.id).forEach(::put)
            changes.forEach(::put)
            put("ifUpdatedAt", from.updatedAt)
        },
    )
}

fun deleteSchedule(id: String) = SessionCall(SessionMethods.deleteSchedule, key(id))
