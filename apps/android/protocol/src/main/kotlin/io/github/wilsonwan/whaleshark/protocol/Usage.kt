package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import java.math.BigInteger
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

data class SpeedCost(
    val standardCostMicros: BigInteger,
    val fastCostMicros: BigInteger,
    val extraCostMicros: BigInteger?,
    val partial: Boolean,
)

enum class UsagePriced {
    REPORTED,
    ESTIMATED,
    MIXED,
    UNPRICED,
}

/**
 * Token counts and costs over a time range. Costs are in millionths of a US dollar.
 * [cacheSavingsMicros] is null from servers that do not report it, and [cacheHitRate] is null when
 * nothing was read.
 */
data class UsageFigures(
    val input: BigInteger,
    val output: BigInteger,
    val cacheRead: BigInteger,
    val cacheWrite: BigInteger,
    val turns: Long,
    val reportedCostMicros: BigInteger,
    val estimatedCostMicros: BigInteger,
    val unpricedTokens: BigInteger,
    val cacheSavingsMicros: BigInteger?,
    val cacheHitRate: Double?,
    val priced: UsagePriced,
    val speed: SpeedCost? = null,
) {
    val tokens: BigInteger
        get() = input + output + cacheRead + cacheWrite

    val costMicros: BigInteger
        get() = reportedCostMicros + estimatedCostMicros
}

data class ModelTokens(
    val input: BigInteger,
    val output: BigInteger,
    val cacheRead: BigInteger,
    val cacheWrite: BigInteger,
) {
    val tokens: BigInteger
        get() = input + output + cacheRead + cacheWrite
}

/**
 * [model] is null for the agent's default model, and [tokens] is null from servers that name only
 * the models.
 */
data class UsedModel(val agent: String, val model: String?, val tokens: ModelTokens? = null)

sealed interface UsageRow {
    val figures: UsageFigures

    /** [model] is null for the agent's default model. */
    data class Model(
        override val figures: UsageFigures,
        val agent: String,
        val model: String?,
        val customPrice: Boolean = false,
    ) : UsageRow

    data class Project(
        override val figures: UsageFigures,
        val project: String,
        val name: String,
        val removed: Boolean = false,
    ) : UsageRow

    /** [title] is empty for an untitled session. */
    data class Session(
        override val figures: UsageFigures,
        val session: String,
        val title: String,
        val agent: String,
    ) : UsageRow
}

/** One agent's tokens and cost in millionths of a US dollar, for each bucket asked for. */
data class UsageTrend(
    val agent: String,
    val tokens: List<BigInteger>,
    val costMicros: List<BigInteger>,
)

/**
 * A report is [scanning] while the server still reads history; ask again for the finished one.
 * [trend] is null from servers that do not keep history. [next] is the offset of further rows.
 */
data class UsageReport(
    val totals: UsageFigures,
    val sessions: Long?,
    val scanning: Boolean,
    val trend: List<UsageTrend>?,
    val rows: List<UsageRow>,
    val next: Long?,
    val pricesAsOf: String?,
    val overridden: Long,
)

enum class UsageGroup(val wire: String) {
    MODEL("model"),
    PROJECT("project"),
    SESSION("session"),
}

/** One limit an agent's plan sets. [percentUsed] is from 0 to 100. */
data class LimitWindow(
    val id: String,
    val label: String,
    val scope: String?,
    val percentUsed: Double?,
    val resetsAt: Long?,
    val lengthMs: Long?,
)

/** Resets an account holds; [kind] is `full`, `session`, `weekly` or `fable`. */
data class LimitCredit(
    val kind: String,
    val expiresAt: Long?,
    val count: Long,
    val handle: String? = null,
)

/** [accountKey] tells accounts apart without naming them; [accountLabel] names one for a person. */
data class AccountLimits(
    val accountKey: String?,
    val accountLabel: String?,
    val credits: List<LimitCredit>?,
    val plan: String?,
    val windows: List<LimitWindow>,
    val banked: Long?,
)

enum class LimitState {
    OK,
    MISSING,
    FAILED,
    WAITING,
}

/** Why the limits of an agent are not asked for: nobody answered whether they may be, or no. */
enum class LimitChoice {
    OPEN,
    NO,
}

data class AgentLimits(
    val agent: String,
    val state: LimitState,
    val limits: AccountLimits?,
    val readAt: Long?,
    val message: String?,
    val spendReset: Boolean = false,
    val resetId: String? = null,
    /** Null with a yes, for an agent without limits, and from an older server. */
    val choice: LimitChoice? = null,
)

/**
 * What a server could read of an agent outside Whaleshark: the conversations it saved by itself in
 * [history], and the [limits] of its plan.
 */
data class OutsideUsage(
    val agent: String,
    val name: String,
    val history: Boolean,
    val limits: Boolean,
)

private val digits = Regex("[1-9][0-9]*")

private fun readAmount(value: JsonElement, path: String): BigInteger {
    val primitive = value as? JsonPrimitive
    if (primitive?.isString == true) {
        if (!digits.matches(primitive.content) || primitive.content.length > 64)
            invalid(path, "expected a whole number")
        return BigInteger(primitive.content)
    }
    return BigInteger.valueOf(readCount(value, path))
}

private fun Fields.amount(key: String) = readAmount(required(key), at(key))

private fun readShare(value: JsonElement, path: String, max: Double): Double {
    val number =
        (value as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()
            ?: invalid(path, "expected a number")
    if (number !in 0.0..max) invalid(path, "expected a number from 0 to $max")
    return number
}

private fun Fields.agent(key: String) =
    string(key).also {
        if (!agentId.matches(it) || it.length > Limits.MAX_AGENT_ID_LENGTH)
            invalid(at(key), "invalid agent id")
    }

internal fun readFigures(f: Fields) =
    UsageFigures(
        f.amount("input"),
        f.amount("output"),
        f.amount("cacheRead"),
        f.amount("cacheWrite"),
        f.count("turns"),
        f.amount("reportedCostMicros"),
        f.amount("estimatedCostMicros"),
        f.amount("unpricedTokens"),
        f.optional("cacheSavingsMicros", ::readAmount),
        f.orNull("cacheHitRate") { v, p -> readShare(v, p, 1.0) },
        f.enum("priced"),
        f.optional("speed") { value, path ->
            val speed = Fields(readObject(value, path), path)
            SpeedCost(
                speed.amount("standardCostMicros"),
                speed.amount("fastCostMicros"),
                speed.orNull("extraCostMicros", ::readAmount),
                speed.boolean("partial"),
            )
        },
    )

internal fun readUsedModel(f: Fields) =
    UsedModel(
        f.agent("agent"),
        f.orNull("model", ::readModelId),
        f.optional("tokens") { value, path -> readTokens(Fields(readObject(value, path), path)) },
    )

private fun readTokens(f: Fields) =
    ModelTokens(
        f.amount("input"),
        f.amount("output"),
        f.amount("cacheRead"),
        f.amount("cacheWrite"),
    )

private fun readRow(f: Fields): UsageRow {
    val figures = readFigures(f)
    return when {
        "model" in f.json ->
            UsageRow.Model(
                figures,
                f.agent("agent"),
                f.orNull("model", ::readModelId),
                f.optional("customPrice", ::readBoolean) ?: false,
            )
        "project" in f.json ->
            UsageRow.Project(
                figures,
                f.text("project", Limits.MAX_ENTITY_ID_LENGTH),
                f.text("name", Limits.MAX_PROJECT_NAME_LENGTH),
                "removed" in f.json && f.boolean("removed"),
            )
        "session" in f.json ->
            UsageRow.Session(
                figures,
                f.text("session", Limits.MAX_ENTITY_ID_LENGTH),
                f.string("title").also {
                    if (it.codePointCount(0, it.length) > Limits.MAX_TITLE_LENGTH)
                        invalid(f.at("title"), "too long")
                },
                f.agent("agent"),
            )
        else -> invalid(f.path, "expected a model, project or session row")
    }
}

private fun readTrend(f: Fields): UsageTrend {
    val values = f.array("values")
    if (values.size > 90) invalid(f.at("values"), "too many values")
    val pairs = values.mapIndexed { i, value ->
        val path = "${f.at("values")}[$i]"
        val pair = readArray(value, path)
        if (pair.size != 2) invalid(path, "expected two amounts")
        readAmount(pair[0], "$path[0]") to readAmount(pair[1], "$path[1]")
    }
    return UsageTrend(f.agent("agent"), pairs.map { it.first }, pairs.map { it.second })
}

internal fun readUsageReport(f: Fields) =
    UsageReport(
        readFigures(f.fields("totals")),
        f.optional("sessions", ::readCount),
        f.optional("scanning") { _, _ -> f.boolean("scanning") } ?: false,
        f.optional("trend") { _, _ -> f.list("trend", max = 64, read = ::readTrend) },
        f.list("rows", max = 200, read = ::readRow),
        f.orNull("next", ::readCount),
        f.orNull("pricesAsOf") { v, p -> readString(v, p) },
        f.count("overridden"),
    )

private fun readWindow(f: Fields) =
    LimitWindow(
        f.string("id"),
        f.text("label", 100),
        f.orNull("scope") { v, p -> readText(v, p, 100) },
        f.orNull("percentUsed") { v, p -> readShare(v, p, 100.0) },
        f.orNull("resetsAt", ::readCount),
        f.orNull("lengthMs", ::readCount),
    )

private fun readLimits(f: Fields): AccountLimits {
    val account = f.optional("account") { _, _ -> f.fields("account") }
    return AccountLimits(
        account?.string("key"),
        account?.optional("label") { v, p -> readText(v, p, 254) },
        f.optional("credits") { _, _ ->
            f.list("credits", max = 64) {
                LimitCredit(
                    it.one("kind", "full", "session", "weekly", "fable"),
                    it.orNull("expiresAt", ::readCount),
                    it.count("count"),
                    it.optional("handle", ::readResetId),
                )
            }
        },
        f.orNull("plan") { v, p -> readText(v, p, 100) },
        f.list("windows", max = 16, read = ::readWindow),
        f.orNull("banked", ::readCount),
    )
}

private fun readResetId(value: JsonElement, path: String) =
    readString(value, path).also {
        if (!Regex("[A-Za-z0-9_-]{16,64}").matches(it)) invalid(path, "invalid reset ID")
    }

internal fun readAgentLimits(f: Fields) =
    AgentLimits(
        f.agent("agent"),
        f.enum("state"),
        f.orNull("limits") { _, _ -> readLimits(f.fields("limits")) },
        f.orNull("readAt", ::readCount),
        f.orNull("message") { v, p -> readText(v, p, 400) },
        "spendReset" in f.json && f.boolean("spendReset"),
        f.optional("resetId", ::readResetId),
        f.optional("choice") { _, _ -> f.enum<LimitChoice>("choice") },
    )

data class CustomAccount(val id: String, val label: String, val windows: List<LimitWindow>)

data class CustomReading(
    val name: String,
    val state: LimitState,
    val accounts: List<CustomAccount>,
    val readAt: Long?,
    val message: String?,
)

data class CustomLimits(val source: CustomReading?)

internal fun readCustomLimits(f: Fields) =
    CustomLimits(
        f.orNull("source") { _, _ ->
            val source = f.fields("source")
            CustomReading(
                source.text("name", 2048),
                source.enum("state"),
                source.list("accounts", max = 16) { account ->
                    CustomAccount(
                        account.string("id"),
                        account.text("label", 100),
                        account.list("windows", min = 1, max = 16) { window ->
                            val share =
                                readShare(
                                    window.required("percentUsed"),
                                    window.at("percentUsed"),
                                    100.0,
                                )
                            LimitWindow(
                                window.string("id"),
                                window.text("label", 100),
                                null,
                                share,
                                window.orNull("resetsAt", ::readCount),
                                null,
                            )
                        },
                    )
                },
                source.orNull("readAt", ::readCount),
                source.orNull("message") { v, p -> readText(v, p, 400) },
            )
        }
    )

fun customLimits(refresh: Boolean = false) =
    SessionCall(
        SessionMethods.customLimits,
        buildJsonObject { if (refresh) put("refresh", true) },
    )

internal fun readUsageLimits(f: Fields) = f.list("agents", read = ::readAgentLimits)

internal fun readUsageSources(f: Fields) =
    f.list("agents", max = Limits.MAX_AGENTS) {
        OutsideUsage(
            it.agent("agent"),
            it.text("name", Limits.MAX_AGENT_TEXT_LENGTH),
            it.boolean("history"),
            it.boolean("limits"),
        )
    }

/**
 * The usage between [since] and [until], in milliseconds since the epoch, with a trend point at
 * each of [buckets]: the first is [since] and each later one is later than the one before.
 * [everything] counts agent history from outside Whaleshark too, as the desktop page does.
 */
fun usageReport(
    since: Long,
    until: Long,
    buckets: List<Long>?,
    by: UsageGroup,
    agent: String? = null,
    offset: Long = 0,
    everything: Boolean = true,
) =
    SessionCall(
        SessionMethods.usageReport,
        buildJsonObject {
            require(since < until && (buckets == null || buckets.firstOrNull() == since))
            put("since", since)
            put("until", until)
            if (everything) put("scope", "all")
            if (buckets != null)
                putJsonArray("buckets") { buckets.forEach { add(JsonPrimitive(it)) } }
            put("by", by.wire)
            if (agent != null) put("agent", agent)
            put("offset", offset)
        },
    )

fun usageLimits(refresh: Boolean = false, scoped: Boolean = false) =
    SessionCall(
        SessionMethods.usageLimits,
        buildJsonObject {
            if (refresh) put("refresh", true)
            if (scoped) put("includeScopedCredits", true)
        },
    )

/** What the server could read outside Whaleshark. Only for one that announces [USAGE_CHOICE]. */
fun usageSources() = SessionCall(SessionMethods.usageSources, buildJsonObject {})

const val RESET_ID = "reset-id"

fun spendReset(agent: String, accountKey: String, resetId: String, handle: String?) =
    SessionCall(
        SessionMethods.spendReset,
        buildJsonObject {
            put("agent", agent)
            put("accountKey", accountKey)
            put("resetId", resetId)
            if (handle != null) put("handle", handle)
        },
    )
