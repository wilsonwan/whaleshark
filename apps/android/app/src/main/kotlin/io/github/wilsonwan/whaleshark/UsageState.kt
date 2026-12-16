package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AccountLimits
import io.github.wilsonwan.whaleshark.protocol.AgentLimits
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsageGroup
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageReport
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.math.BigInteger
import java.time.Instant
import java.time.ZoneId
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class UsageMetric(val label: String) {
    COST("Cost"),
    TOKENS("Tokens"),
    LIMITS("Limits"),
}

internal val usageRanges = listOf(1, 7, 30, 90)

internal fun rangeLabel(days: Int) = if (days == 1) "24h" else "${days}d"

/** A connection the page reads from. */
internal class UsageSource(val id: String, val name: String, val sessions: MachineSessions) {
    val connection: Connected?
        get() = sessions.connection
}

internal class Reading(val machine: String, val name: String, val entry: AgentLimits)

/** One account's limits, read on the connections named in [names]. */
internal class Plan(
    val key: String,
    val agent: String,
    val names: List<String>,
    val limits: AccountLimits,
    val current: Boolean,
)

private const val HOUR = 3_600_000L
private const val DAY = 86_400_000L
private const val SCAN_PAUSE_MS = 1500L
private const val MOST_ROWS = 2000

/** The range of the last [days] days up to [now], in the phone's time zone, and its buckets. */
internal fun usageRange(days: Int, now: Long, zone: ZoneId = ZoneId.systemDefault()): List<Long> {
    val until = now + 1
    if (days == 1) return List(24) { until - DAY + it * HOUR }
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return List(days) {
        today.minusDays((days - 1 - it).toLong()).atStartOfDay(zone).toEpochSecond() * 1000
    }
}

internal class UsageState(private val clock: () -> Long = System::currentTimeMillis) {
    var metric by mutableStateOf(UsageMetric.COST)
    var days by mutableIntStateOf(7)
    var machine by mutableStateOf<String?>(null)
    var agent by mutableStateOf<String?>(null)
    var by by mutableStateOf(UsageGroup.MODEL)

    /** The bucket whose amounts the card shows instead of the whole range. */
    var day by mutableStateOf<Int?>(null)
    var filtering by mutableStateOf(false)

    var buckets by mutableStateOf(emptyList<Long>())
        private set

    val reports = mutableStateMapOf<String, UsageReport>()
    val readings = mutableStateMapOf<String, List<Reading>>()
    val errors = mutableStateMapOf<String, String>()
    private val pending = mutableStateMapOf<String, Boolean>()

    val loading: Boolean
        get() = pending.isNotEmpty()

    val scanning: Boolean
        get() = reports.values.any { it.scanning }

    private var asked: List<Any?>? = null
    private val jobs = mutableListOf<Job>()

    fun now() = clock()

    fun choose(metric: UsageMetric) {
        this.metric = metric
        day = null
    }

    fun chooseDays(days: Int) {
        this.days = days
        day = null
    }

    fun toggle(day: Int) {
        this.day = if (this.day == day) null else day
    }

    /** Reads again when what is asked changed, or always with [refresh]. */
    fun observe(sources: List<UsageSource>, refresh: Boolean = false) {
        val chosen = sources.filter { machine == null || it.id == machine }
        val key =
            listOf(
                metric == UsageMetric.LIMITS,
                days,
                agent,
                by,
                chosen.map { it.id to it.connection },
            )
        if (!refresh && key == asked) return
        asked = key
        jobs.forEach { it.cancel() }
        jobs.clear()
        reports.clear()
        readings.clear()
        errors.clear()
        pending.clear()
        day = null
        val limits = metric == UsageMetric.LIMITS
        val range = usageRange(days, clock())
        buckets = range
        for (source in chosen) {
            val connection = source.connection ?: continue
            pending[source.id] = true
            jobs +=
                source.sessions.scope.launch {
                    try {
                        if (limits) readLimits(source, connection, refresh)
                        else readReport(source, connection, range)
                    } finally {
                        pending.remove(source.id)
                    }
                }
        }
    }

    private suspend fun readLimits(source: UsageSource, connection: Connected, refresh: Boolean) {
        when (val result = source.sessions.actions.usageLimits(connection, refresh)) {
            is SessionResult.Failure ->
                errors[source.id] = "${source.name} · ${result.reportMessage()}"
            is SessionResult.Success ->
                readings[source.id] = result.value.map { Reading(source.id, source.name, it) }
        }
    }

    private suspend fun readReport(source: UsageSource, connection: Connected, range: List<Long>) {
        val since = range.first()
        val until = clock() + 1
        var offset = 0L
        var gathered: UsageReport? = null
        while (true) {
            val result =
                source.sessions.actions.usageReport(
                    connection,
                    since,
                    until,
                    range,
                    by,
                    agent,
                    offset,
                )
            val report =
                when (result) {
                    is SessionResult.Failure -> {
                        errors[source.id] = "${source.name} · ${result.reportMessage()}"
                        return
                    }
                    is SessionResult.Success -> result.value
                }
            if (report.scanning) {
                reports[source.id] = report
                delay(SCAN_PAUSE_MS)
                continue
            }
            val joined = gathered?.let { report.copy(rows = it.rows + report.rows) } ?: report
            gathered = joined
            val next = report.next
            if (next != null && next > offset && joined.rows.size < MOST_ROWS) {
                offset = next
                continue
            }
            if (next != null) errors[source.id] = "${source.name} · Breakdown truncated"
            reports[source.id] = joined
            return
        }
    }
}

private fun SessionResult.Failure.reportMessage() =
    if (code == "unknown_method") "The server is too old for usage reports"
    else message.trim().ifEmpty { "Could not read the usage report." }

private val providers =
    mapOf(
        "codex" to "Codex",
        "claudecode" to "Claude Code",
        "opencode" to "OpenCode Go",
        "grok" to "Grok Build",
        "antigravity" to "Antigravity",
        "copilot" to "GitHub Copilot",
        "pi" to "Pi",
    )

internal val usageAgents: Set<String>
    get() = providers.keys

internal fun usageAgentName(id: String) = providers[id] ?: id

internal fun combine(rows: List<UsageFigures>): UsageFigures? {
    val first = rows.firstOrNull() ?: return null
    if (rows.size == 1) return first
    fun sum(pick: (UsageFigures) -> BigInteger) = rows.fold(BigInteger.ZERO) { a, r -> a + pick(r) }
    val read = sum { it.cacheRead }
    val input = sum { it.input }
    val denominator = read + input
    return UsageFigures(
        input,
        sum { it.output },
        read,
        sum { it.cacheWrite },
        rows.sumOf { it.turns },
        sum { it.reportedCostMicros },
        sum { it.estimatedCostMicros },
        sum { it.unpricedTokens },
        if (rows.all { it.cacheSavingsMicros != null }) sum { it.cacheSavingsMicros!! } else null,
        if (denominator.signum() == 0) null else read.toDouble() / denominator.toDouble(),
        if (rows.all { it.priced == first.priced }) first.priced else UsagePriced.MIXED,
    )
}

private val cent = BigInteger.valueOf(10_000)

/** Millionths of a dollar as dollars and cents, the way the desktop page writes them. */
internal fun dollars(micros: BigInteger): String {
    if (micros.signum() > 0 && micros < cent) return "< $0.01"
    val cents = (micros + BigInteger.valueOf(5000)) / cent
    val whole = cents / BigInteger.valueOf(100)
    val part = (cents % BigInteger.valueOf(100)).toString().padStart(2, '0')
    return "$" + "%,d".format(java.util.Locale.UK, whole) + "." + part
}

/** A count in a few characters: 950, 1.2K, 3.45M. */
internal fun compact(n: Double): String {
    val units = listOf(1e12 to "T", 1e9 to "B", 1e6 to "M", 1e3 to "K")
    for ((size, unit) in units) if (n >= size) return trim(n / size) + unit
    return trim(n)
}

internal fun compact(n: BigInteger) = compact(n.toDouble())

private fun trim(n: Double) = "%.2f".format(java.util.Locale.ROOT, n).trimEnd('0').trimEnd('.')

internal fun amount(figures: UsageFigures, tokens: Boolean) =
    when {
        tokens -> compact(figures.tokens)
        figures.priced == UsagePriced.UNPRICED -> "Unpriced"
        else -> dollars(figures.costMicros)
    }

internal fun axis(n: Double, tokens: Boolean) =
    if (tokens) compact(n)
    else
        "$" +
            if (n < 1 && n > 0) "%.4f".format(java.util.Locale.ROOT, n).trimEnd('0') else compact(n)

/** The top of a chart whose four equal steps are round numbers and reach [high]. */
internal fun chartCeiling(high: Double): Double {
    if (high <= 0) return 1.0
    val quarter = high / 4
    val unit = 10.0.pow(floor(log10(quarter)))
    val step = listOf(1.0, 2.0, 2.5, 3.0, 4.0, 5.0, 10.0).first { it * unit >= quarter } * unit
    return step * 4
}

internal fun headline(total: UsageFigures, tokens: Boolean) =
    when {
        tokens -> "Tokens processed"
        total.priced == UsagePriced.REPORTED -> "Reported cost"
        total.priced == UsagePriced.MIXED -> "Reported + estimated cost"
        else -> "Estimated API cost"
    }

/** Each agent's amount per bucket: tokens, or cost in dollars. Agents sorted by id. */
internal fun trends(
    reports: Collection<UsageReport>,
    size: Int,
    tokens: Boolean,
): List<Pair<String, List<Double>>> {
    val values = sortedMapOf<String, DoubleArray>()
    for (report in reports) for (trend in report.trend.orEmpty()) {
        if (trend.tokens.size != size) continue
        val row = values.getOrPut(trend.agent) { DoubleArray(size) }
        for (i in 0 until size) row[i] +=
            if (tokens) trend.tokens[i].toDouble() else trend.costMicros[i].toDouble() / 1e6
    }
    return values.map { (agent, row) -> agent to row.toList() }
}

private fun period(window: LimitWindow) =
    when (window.lengthMs) {
        18_000_000L -> "5h"
        604_800_000L -> "Weekly"
        else -> window.label
    }

internal fun windowName(agent: String, window: LimitWindow): String {
    val period = period(window)
    val scope = window.scope
    return when {
        agent == "claudecode" && period == "Weekly" -> "Weekly · " + (scope ?: "All models")
        agent == "grok" -> window.label
        scope == null || scope in period -> period
        else -> "$scope · $period"
    }
}

internal fun planName(agent: String, plan: String?): String? {
    if (plan == null || plan == usageAgentName(agent)) return null
    if (agent == "codex")
        when (plan.lowercase().replace(Regex("[_ -]"), "")) {
            "prolite",
            "pro100" -> return "Pro 100"
            "pro",
            "pro200" -> return "Pro 200"
            "promax",
            "pro500" -> return "Pro 500"
        }
    return plan
}

/** The time left until something, such as `2d 3h 5m`. */
internal fun timeLeft(ms: Long): String {
    val minutes = (ms + 59_999) / 60_000
    val days = minutes / 1440
    val hours = minutes / 60 % 24
    return listOfNotNull(
            "${days}d".takeIf { days > 0 },
            "${hours}h".takeIf { hours > 0 },
            "${minutes % 60}m".takeIf { days == 0L && minutes % 60 > 0 },
        )
        .joinToString(" ")
}

private fun ordered(windows: List<LimitWindow>) =
    windows
        .groupBy { it.scope }
        .values
        .flatMap { group -> group.sortedBy { it.lengthMs ?: Long.MAX_VALUE } }

private fun AccountLimits.reported() =
    windows.isNotEmpty() || (banked ?: 0) > 0 || !credits.isNullOrEmpty()

/** The accounts the readings cover, one plan each, sorted by agent name. */
internal fun accounts(readings: List<Reading>): List<Plan> {
    class Best(val reading: Reading, val names: MutableList<String>)
    val plans = linkedMapOf<String, Best>()
    for (reading in readings) {
        val entry = reading.entry
        val limits = entry.limits ?: continue
        if (!limits.reported()) continue
        val key =
            listOf(
                    entry.agent,
                    limits.accountKey,
                    if (limits.accountKey == null) reading.machine else null,
                )
                .toString()
        val prior = plans[key]
        val names = prior?.names ?: mutableListOf()
        if (reading.name !in names) names += reading.name
        val current = entry.state == LimitState.OK
        val better =
            prior == null ||
                if (current != (prior.reading.entry.state == LimitState.OK)) current
                else (entry.readAt ?: 0) > (prior.reading.entry.readAt ?: 0)
        plans[key] = if (better) Best(reading, names) else prior
    }
    return plans
        .map { (key, best) ->
            val entry = best.reading.entry
            val limits = checkNotNull(entry.limits)
            Plan(
                key,
                entry.agent,
                best.names,
                limits.copy(windows = ordered(limits.windows)),
                entry.state == LimitState.OK,
            )
        }
        .sortedBy { usageAgentName(it.agent) }
}

/** How many resets of each kind the plan holds that have not expired, as words. */
internal fun resets(plan: Plan, now: Long): List<String> {
    val credits =
        plan.limits.credits
            ?: listOfNotNull(
                plan.limits.banked
                    ?.takeIf { it > 0 && plan.agent != "claudecode" }
                    ?.let { io.github.wilsonwan.whaleshark.protocol.LimitCredit("full", null, it) }
            )
    val counts = linkedMapOf<String, Long>()
    for (credit in credits) {
        if (credit.expiresAt != null && credit.expiresAt!! <= now) continue
        counts[credit.kind] = (counts[credit.kind] ?: 0) + credit.count
    }
    return listOf("session", "weekly", "fable", "full").mapNotNull { kind ->
        val count = counts[kind] ?: return@mapNotNull null
        val name =
            when (kind) {
                "full" -> ""
                "session" -> "5h "
                "weekly" -> "weekly "
                else -> "Fable "
            }
        "$count ${name}reset" + if (count == 1L) "" else "s"
    }
}
