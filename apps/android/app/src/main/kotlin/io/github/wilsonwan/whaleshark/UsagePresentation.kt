package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.USAGE_PRICING
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import java.math.BigInteger
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToLong

internal data class UsageLabels(
    val names: Map<String, String> = emptyMap(),
    val zone: ZoneId = ZoneId.systemDefault(),
    val hours24: Boolean = true,
) {
    fun name(agent: String) = names[agent] ?: usageAgentName(agent)
}

@Immutable internal data class UsageAmount(val agent: String, val text: String)

@Immutable
internal class UsageBucket(
    val amount: String,
    val agents: List<UsageAmount>,
    val spoken: String,
)

@Immutable internal class UsageLine(val agent: String, val heights: List<Float>)

@Immutable
internal data class BreakdownRow(
    val key: String,
    val label: String,
    val icon: String?,
    val color: String?,
    val amount: String,
    val share: Float,
    val model: UsageRow.Model?,
)

@Immutable
internal class UsageAmounts(
    val title: String,
    val whole: UsageBucket,
    val days: List<UsageBucket>,
    val lines: List<UsageLine>,
    val axis: List<String>,
    val rows: List<BreakdownRow>,
)

@Immutable internal data class TokenPart(val label: String, val sweep: Float)

@Immutable
internal class UsageSummary(
    val buckets: List<Long>,
    val dates: List<String>,
    val sessions: String?,
    val missingHistory: Boolean,
    val totals: List<List<Pair<String, String>>>,
    val tokenCount: String,
    val mix: List<TokenPart>,
    val cost: UsageAmounts,
    val tokens: UsageAmounts,
    val more: String?,
    val figures: UsageFigures,
)

internal fun UsageRow.label() =
    when (this) {
        is UsageRow.Model -> model ?: "Default"
        is UsageRow.Project -> if (removed) "$name (removed)" else name
        is UsageRow.Session -> title.ifEmpty { "Untitled session" }
    }

private val UsageRow.key
    get() =
        when (this) {
            is UsageRow.Model -> "model:$agent:" + (model?.let { "=$it" } ?: "")
            is UsageRow.Project -> "project:$project"
            is UsageRow.Session -> "session:$agent:$session"
        }

private class RankedRow(val key: String, row: UsageRow, val figures: UsageFigures) {
    val model = (row as? UsageRow.Model)?.copy(figures = figures)
    val label = row.label()
    val agent =
        when (row) {
            is UsageRow.Model -> row.agent
            is UsageRow.Session -> row.agent
            is UsageRow.Project -> null
        }
    val cost = figures.costMicros
    val tokens = figures.tokens
}

private const val SHOWN_ROWS = 100

private fun List<RankedRow>.ranked(tokens: Boolean, oneAgent: String?): List<BreakdownRow> {
    fun size(row: RankedRow) = if (tokens) row.tokens else row.cost
    val sorted = sortedByDescending(::size)
    val high = sorted.firstOrNull()?.let(::size)?.toDouble()?.coerceAtLeast(1.0) ?: 1.0
    return sorted.take(SHOWN_ROWS).map { row ->
        BreakdownRow(
            row.key,
            row.label,
            row.agent,
            row.agent ?: oneAgent,
            amount(row.figures, tokens),
            (size(row).toDouble() / high).toFloat().coerceIn(0f, 1f),
            row.model,
        )
    }
}

private fun UsageFigures.mix(): List<TokenPart> {
    val size = tokens
    return listOf(input, output, cacheRead, cacheWrite).map {
        val share =
            if (size.signum() == 0) 0.0
            else (it * BigInteger.valueOf(10_000) / size).toDouble() / 100
        TokenPart("%.1f%%".format(share), (share * 3.6).toFloat())
    }
}

/** The two views of the same reports, including the amounts for each selectable chart point. */
internal fun summarizeUsage(
    answers: List<UsageAnswer.Report>,
    labels: UsageLabels,
    hourly: Boolean,
): UsageSummary? {
    if (answers.none { it.used }) return null
    val reports = answers.map { it.report }
    val standardOnly =
        java.util.Collections.newSetFromMap(java.util.IdentityHashMap<UsageFigures, Boolean>())
    for (answer in answers) {
        if (USAGE_PRICING !in answer.connection.features) continue
        standardOnly.add(answer.report.totals)
        answer.report.rows.forEach { standardOnly.add(it.figures) }
    }
    val total = checkNotNull(combine(reports.map { it.totals }, standardOnly))
    val buckets = answers.maxBy { it.at }.buckets
    val time = TimeWords(labels.zone, labels.hours24)
    val date = DateTimeFormatter.ofPattern("d MMM")
    val dates = buckets.map {
        if (hourly) time.clock(it) else Instant.ofEpochMilli(it).atZone(labels.zone).format(date)
    }
    val sessions =
        if (reports.any { it.sessions == null }) null else reports.sumOf { it.sessions!! }
    val rows =
        reports
            .flatMap { it.rows }
            .groupBy { it.key }
            .map { (key, group) ->
                val first = group.first()
                val figures =
                    if (group.size == 1) first.figures
                    else checkNotNull(combine(group.map { it.figures }, standardOnly))
                val marked =
                    if (
                        first is UsageRow.Model &&
                            group.any { it is UsageRow.Model && it.customPrice }
                    )
                        first.copy(customPrice = true)
                    else first
                RankedRow(key, marked, figures)
            }
    val oneAgent = reports.flatMap { it.trend.orEmpty() }.map { it.agent }.distinct().singleOrNull()

    fun amounts(tokens: Boolean): UsageAmounts {
        val lines =
            trends(answers, buckets, tokens).filter { (_, values) ->
                tokens || values.any { it > 0 } || total.priced == UsagePriced.REPORTED
            }
        val high = lines.maxOfOrNull { (_, values) -> values.maxOrNull() ?: 0.0 } ?: 0.0
        val ceiling = chartCeiling(high)
        fun format(value: Double) =
            if (tokens) compact(value) else dollars(BigInteger.valueOf((value * 1e6).roundToLong()))
        fun bucket(day: Int?): UsageBucket {
            val agents =
                agentAmounts(lines, day, tokens, labels::name).map { (agent, value) ->
                    UsageAmount(agent, format(value))
                }
            if (day == null) return UsageBucket(amount(total, tokens), agents, "")
            val spoken = agents.joinToString(", ") { labels.name(it.agent) + " " + it.text }
            return UsageBucket(
                format(lines.sumOf { it.second[day] }),
                agents,
                dates[day] + ": " + spoken,
            )
        }
        return UsageAmounts(
            headline(total, tokens),
            bucket(null),
            if (lines.isEmpty()) emptyList() else buckets.indices.map { bucket(it) },
            lines.map { (agent, values) ->
                UsageLine(agent, values.map { (1 - it / ceiling).toFloat() })
            },
            (4 downTo 0).map { axis(ceiling * it / 4, tokens) },
            rows.ranked(tokens, oneAgent),
        )
    }
    val tokenCount = compact(total.tokens)
    return UsageSummary(
        buckets,
        dates,
        sessions?.let { "%,d".format(it) + if (it == 1L) " session" else " sessions" },
        reports.any { it.trend == null && it.totals.turns > 0 },
        listOf(
                "Cache savings" to (total.cacheSavingsMicros?.let(::dollars) ?: "Not reported"),
                "Output" to compact(total.output),
                "Uncached input" to compact(total.input + total.cacheWrite),
                "Cached input" to compact(total.cacheRead),
                "Total tokens processed" to tokenCount,
            )
            .chunked(2),
        tokenCount,
        total.mix(),
        amounts(false),
        amounts(true),
        if (rows.size > SHOWN_ROWS) "Showing the first $SHOWN_ROWS of ${"%,d".format(rows.size)}"
        else null,
        total,
    )
}

internal class UsagePlan(val plan: Plan, now: Long) {
    val balance = credits(plan, now)
    val expires = balance.flatMap { it.batches.keys }.filterNotNull().minOrNull()
    val computers = plan.names.joinToString()
    val name = planName(plan.agent, plan.limits.plan)
}

internal class UsagePlans(val plans: List<UsagePlan>, val failures: List<Reading>) {
    val narrow = plans.map { listOf(it) }
    val wide = plans.chunked(2)
}

internal class UsageLimits(
    readings: List<Reading>,
    labels: UsageLabels,
    now: Long,
) {
    private val plans = accounts(readings, labels::name).map { UsagePlan(it, now) }
    private val failures = readings.filter { it.entry.state == LimitState.FAILED }
    private val all = UsagePlans(plans, failures)
    private val byAgent =
        readings
            .map { it.entry.agent }
            .distinct()
            .associateWith { id ->
                UsagePlans(
                    plans.filter { it.plan.agent == id },
                    failures.filter { it.entry.agent == id },
                )
            }

    fun forAgent(agent: String?) = if (agent == null) all else byAgent[agent]
}
