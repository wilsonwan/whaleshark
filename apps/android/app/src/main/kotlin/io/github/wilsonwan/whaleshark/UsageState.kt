package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AccountLimits
import io.github.wilsonwan.whaleshark.protocol.AgentLimits
import io.github.wilsonwan.whaleshark.protocol.LimitCredit
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.protocol.RESET_ID
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsageGroup
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageReport
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.math.BigInteger
import java.time.Instant
import java.time.ZoneId
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlinx.coroutines.CoroutineStart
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

/** Limits read on a connection; [current] is false once that connection dropped. */
internal class Reading(
    val machine: String,
    val name: String,
    val entry: AgentLimits,
    val current: Boolean = true,
)

/** One account's limits, read on the connections named in [names]. */
internal class Plan(
    val key: String,
    val agent: String,
    val names: List<String>,
    val limits: AccountLimits,
    val current: Boolean,
    val reading: Reading,
)

private const val HOUR = 3_600_000L
private const val DAY = 86_400_000L
internal const val USAGE_SCAN_PAUSE_MS = 1500L
private const val MOST_ROWS = 2000

/** Rows and chart points kept in all answers together, a few megabytes. */
internal const val MOST_KEPT = 10_000

/** The range of the last [days] days up to [now], in the phone's time zone, and its buckets. */
internal fun usageRange(days: Int, now: Long, zone: ZoneId = ZoneId.systemDefault()): List<Long> {
    val until = now + 1
    if (days == 1) return List(24) { until - DAY + it * HOUR }
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return List(days) {
        today.minusDays((days - 1 - it).toLong()).atStartOfDay(zone).toEpochSecond() * 1000
    }
}

/** What one connection is asked. A question for plan limits has no [range]. */
internal data class UsageQuestion(
    val sessions: MachineSessions,
    val range: UsageRange?,
)

internal data class UsageRange(val days: Int, val agent: String?, val by: UsageGroup)

/** What [connection] answered about the time up to [at]. */
internal sealed interface UsageAnswer {
    val connection: Connected
    val at: Long
    val size: Int

    /** A [cut] report has only the first rows of its breakdown. */
    class Report(
        override val connection: Connected,
        override val at: Long,
        val buckets: List<Long>,
        val report: UsageReport,
        val cut: Boolean,
    ) : UsageAnswer {
        override val size = report.rows.size + report.trend.orEmpty().sumOf { it.tokens.size } + 1
    }

    class Limits(
        override val connection: Connected,
        override val at: Long,
        val entries: List<AgentLimits>,
    ) : UsageAnswer {
        override val size = entries.size + 1
        val waiting = entries.any { it.state == LimitState.WAITING }
    }
}

internal fun AgentLimits.stillBefore(reset: Long?, duringRead: LongRange = LongRange.EMPTY) =
    state == LimitState.OK &&
        limits?.windows?.any {
            val end = it.resetsAt ?: return@any false
            (end == reset || end in duringRead) && (readAt ?: Long.MAX_VALUE) < end
        } == true

private class UsageFailure(val connection: Connected, val message: String, val old: Boolean)

/** The last answer of one connection to the question on the page, and how it stands. */
internal class UsageShown(
    val source: UsageSource,
    val connection: Connected?,
    val answer: UsageAnswer?,
    val failure: String?,
    val scanning: Boolean,
    val old: Boolean = false,
) {
    /** Whether the answer came over the connection there is now. */
    val current
        get() = connection != null && answer?.connection === connection

    /** Whether a first answer is still to come. */
    val waiting
        get() = connection != null && answer == null && failure == null
}

internal class UsageState(private val clock: () -> Long = System::currentTimeMillis) {
    var metric by mutableStateOf(UsageMetric.COST)
    var days by mutableIntStateOf(7)
    var machine by mutableStateOf<String?>(null)
    var agent by mutableStateOf<String?>(null)
    var by by mutableStateOf(UsageGroup.MODEL)

    /** The start of the bucket whose amounts the card shows instead of the whole range. */
    var day by mutableStateOf<Long?>(null)
    var filtering by mutableStateOf(false)
    var account by mutableStateOf<String?>(null)

    private class Attempt(val sessions: MachineSessions, val id: String) {
        var pending by mutableStateOf(true)
        var checked by mutableStateOf(false)
        var notice by mutableStateOf<String?>(null)
    }

    private val attempts = mutableStateMapOf<String, Attempt>()

    fun notice(plan: Plan) = attempts[plan.key]?.notice

    fun unavailable(plan: Plan, source: UsageSource): String? {
        val connection = source.connection ?: return "Not connected"
        val entry = plan.reading.entry
        val attempt = attempts[plan.key]
        val question = UsageQuestion(source.sessions, null)
        return when {
            RESET_ID !in connection.features -> "Update the server to use resets"
            entry.state == LimitState.WAITING -> "Updating limits…"
            !entry.spendReset -> "Resets unavailable for this agent"
            plan.limits.accountKey == null -> "Account not identified"
            attempt?.pending == true -> "Using reset…"
            !plan.current ||
                answers[question]?.connection !== connection ||
                failures[question]?.connection === connection -> "Refresh limits to use a reset"
            entry.resetId == null ||
                (attempt != null && (!attempt.checked || attempt.id == entry.resetId)) ->
                "Waiting for updated limits"
            else -> null
        }
    }

    fun spend(plan: Plan, source: UsageSource, credit: ResetCredit) {
        val sessions = source.sessions
        val connection = source.connection ?: return
        val question = UsageQuestion(sessions, null)
        val answer = answers[question] as? UsageAnswer.Limits ?: return
        if (unavailable(plan, source) != null || answer.entries.none { it === plan.reading.entry })
            return
        if (credit !in credits(plan, now()) || !credit.usable(plan)) return
        val key = plan.limits.accountKey ?: return
        val id = plan.reading.entry.resetId ?: return
        val attempt = Attempt(sessions, id)
        attempts[plan.key] = attempt
        sessions.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val result = sessions.actions.spendReset(connection, plan.agent, key, id, credit.handle)
            attempt.notice =
                when (result) {
                    is SessionResult.Success ->
                        if (result.value.state == LimitState.OK) "Reset used."
                        else "Reset used. Refresh limits to check the balance."
                    is SessionResult.Failure ->
                        if (result.replyLost || result.code == "timed_out")
                            "Reset answer lost. Check the balance before trying again."
                        else result.message
                }
            attempt.pending = false
            asked.remove(sessions)
            if (range == null && (machine == null || machine == source.id)) {
                stop(sessions)
                sessions.connection?.let { start(question, it, refresh = true) }
            }
        }
    }

    private class Read(val question: UsageQuestion, val connection: Connected) {
        var scanning by mutableStateOf(false)
        var job: Job? = null
        var pendingReset: Long? = null
    }

    private data class View(val range: UsageRange?, val machine: String?)

    private val answers = mutableStateMapOf<UsageQuestion, UsageAnswer>()
    private val failures = mutableStateMapOf<UsageQuestion, UsageFailure>()
    private val reads = mutableStateMapOf<MachineSessions, Read>()
    private val recent = LinkedHashSet<UsageQuestion>()
    /** Answers that still count what a changed choice may leave out. */
    private val outdated = mutableSetOf<UsageQuestion>()
    private val countedWith = mutableMapOf<MachineSessions, Map<String, Boolean>>()

    /** The computers that the question about outside usage was answered for last. */
    var answered by mutableStateOf(emptySet<MachineSessions>())
        private set

    /** Saves an answer for each agent of [given], on its computer. */
    fun allow(given: Map<MachineSessions, Map<String, Boolean>>, saved: () -> Unit) {
        answered = given.keys
        val left = given.keys.toMutableSet()
        for ((sessions, answers) in given) sessions.outside.answer(answers) {
            left -= sessions
            if (left.isEmpty()) saved()
        }
    }

    private var view: View? = null
    private val asked = mutableMapOf<MachineSessions, Connected>()

    val loading: Boolean
        get() = reads.isNotEmpty()

    /** How many rows and chart points are kept. */
    val kept
        get() = answers.values.sumOf { it.size }

    private val range
        get() = if (metric == UsageMetric.LIMITS) null else UsageRange(days, agent, by)

    fun now() = clock()

    fun choose(metric: UsageMetric) {
        this.metric = metric
        day = null
    }

    fun chooseDays(days: Int) {
        this.days = days
        day = null
    }

    private fun List<UsageSource>.chosen() = filter { machine == null || it.id == machine }

    /** The last answers to the question on the page, one for each chosen connection. */
    fun shown(sources: List<UsageSource>): List<UsageShown> =
        sources.chosen().map { source ->
            val question = UsageQuestion(source.sessions, range)
            val connection = source.connection
            val failure = failures[question]?.takeIf { it.connection === connection }
            UsageShown(
                source,
                connection,
                answers[question],
                failure?.message,
                reads[source.sessions]?.takeIf { it.question == question }?.scanning == true,
                old = failure?.old == true,
            )
        }

    /**
     * Asks each chosen connection again when what is asked changed, when that connection is new, or
     * always with [refresh]. The last answers stay until new ones arrive.
     */
    fun observe(sources: List<UsageSource>, refresh: Boolean = false) {
        val chosen = sources.chosen()
        val next = View(range, machine)
        if (next != view) asked.clear()
        view = next
        for (source in sources) forgetOutdated(source.sessions, next.range)
        for (sessions in reads.keys - chosen.map { it.sessions }.toSet()) stop(sessions)
        for (source in chosen) {
            val sessions = source.sessions
            val question = UsageQuestion(sessions, next.range)
            recent.remove(question)
            recent.add(question)
            val connection = source.connection
            val running = reads[sessions]
            val reading = running?.question == question && running.connection === connection
            if (!reading) stop(sessions)
            if (connection == null) {
                asked.remove(sessions)
                continue
            }
            sessions.outside.read(connection, fresh = refresh)
            val before = asked.put(sessions, connection)
            if (!refresh && (reading || before === connection)) continue
            stop(sessions)
            val checkBalance =
                question.range == null &&
                    attempts.values.any {
                        it.sessions === sessions && !it.pending && !it.checked
                    }
            start(question, connection, refresh || checkBalance)
        }
    }

    /**
     * After a change of what may be read, only the page keeps an answer, until it is read again.
     */
    private fun forgetOutdated(sessions: MachineSessions, onPage: UsageRange?) {
        val now = sessions.outside.answers
        val before = if (now == null) null else countedWith.put(sessions, now)
        if (before != null && before != now) {
            outdated += answers.keys.filter { it.sessions === sessions }
            asked.remove(sessions)
            stop(sessions)
        }
        outdated
            .filter {
                it.sessions === sessions && (it.range != onPage || sessions.connection == null)
            }
            .forEach(::forget)
    }

    fun refreshLimits(source: UsageSource, reset: Long) {
        val connection = source.connection ?: return
        val sessions = source.sessions
        if (asked[sessions] !== connection || metric != UsageMetric.LIMITS) return
        val read = reads[sessions]
        if (read != null) read.pendingReset = reset
        else start(UsageQuestion(sessions, null), connection, refresh = false, reset = reset)
    }

    /** Makes the next [observe] ask again, as when the person comes back to the page. */
    fun leave() {
        asked.clear()
    }

    /** Drops what is kept of every connection but [machines], by the connection's id. */
    fun keepOnly(machines: Map<String, MachineSessions>) {
        val live = machines.values.toSet()
        for (sessions in reads.keys - live) stop(sessions)
        recent.filter { it.sessions !in live }.forEach(::forget)
        asked.keys.retainAll(live)
        countedWith.keys.retainAll(live)
        answered = answered intersect live
        attempts.keys.removeAll { attempts[it]?.sessions !in live }
        if (machine !in machines) machine = null
    }

    private fun stop(sessions: MachineSessions) {
        reads.remove(sessions)?.job?.cancel()
    }

    private fun forget(question: UsageQuestion) {
        recent.remove(question)
        answers.remove(question)
        failures.remove(question)
        outdated.remove(question)
    }

    private fun start(
        question: UsageQuestion,
        connection: Connected,
        refresh: Boolean,
        reset: Long? = null,
    ) {
        val read = Read(question, connection)
        read.pendingReset = reset
        reads[question.sessions] = read
        read.job =
            question.sessions.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    val range = question.range
                    if (range != null) {
                        val result = readReport(read, range)
                        question.sessions.outside.settle(connection)
                        if (reads[question.sessions] === read) finish(read, result)
                    } else {
                        while (reads[question.sessions] === read) {
                            val started = clock()
                            val result = readLimits(question.sessions, connection, refresh)
                            question.sessions.outside.settle(connection)
                            if (reads[question.sessions] !== read) break
                            finish(read, result)
                            if (result !is SessionResult.Success) break
                            if (!result.value.waiting) {
                                val duringRead = (started + 1)..result.value.at
                                if (
                                    result.value.entries.none {
                                        it.stillBefore(read.pendingReset, duringRead)
                                    }
                                )
                                    break
                                read.pendingReset = null
                            }
                            delay(USAGE_SCAN_PAUSE_MS)
                        }
                    }
                } finally {
                    if (reads[question.sessions] === read) reads.remove(question.sessions)
                }
            }
    }

    private fun finish(read: Read, result: SessionResult<UsageAnswer>) {
        val question = read.question
        when (result) {
            is SessionResult.Failure -> {
                if (outdated.remove(question)) answers.remove(question)
                failures[question] =
                    UsageFailure(
                        read.connection,
                        result.reportMessage(),
                        old = result.code == "unknown_method",
                    )
            }
            is SessionResult.Success -> {
                failures.remove(question)
                outdated.remove(question)
                answers[question] = result.value
                val limits = result.value as? UsageAnswer.Limits
                if (limits != null && !limits.waiting)
                    for (attempt in attempts.values) if (
                        attempt.sessions === question.sessions && !attempt.pending
                    )
                        attempt.checked = true
                val onPage = view?.range
                for (old in recent.filter { it.range != onPage }) {
                    if (kept <= MOST_KEPT) break
                    forget(old)
                }
            }
        }
    }

    private suspend fun readLimits(
        sessions: MachineSessions,
        connection: Connected,
        refresh: Boolean,
    ): SessionResult<UsageAnswer.Limits> =
        when (val result = sessions.actions.usageLimits(connection, refresh)) {
            is SessionResult.Failure -> result
            is SessionResult.Success ->
                SessionResult.Success(UsageAnswer.Limits(connection, clock(), result.value))
        }

    private suspend fun readReport(read: Read, range: UsageRange): SessionResult<UsageAnswer> {
        val at = clock()
        val buckets = usageRange(range.days, at)
        var offset = 0L
        var gathered: UsageReport? = null
        while (true) {
            val result =
                read.question.sessions.actions.usageReport(
                    read.connection,
                    buckets.first(),
                    at + 1,
                    buckets,
                    range.by,
                    range.agent,
                    offset,
                )
            val report =
                when (result) {
                    is SessionResult.Failure -> return result
                    is SessionResult.Success -> result.value
                }
            read.scanning = report.scanning
            if (report.scanning) {
                delay(USAGE_SCAN_PAUSE_MS)
                continue
            }
            val joined =
                gathered?.let { it.copy(rows = it.rows + report.rows, next = report.next) }
                    ?: report
            gathered = joined
            val next = report.next
            if (next != null && next > offset && joined.rows.size < MOST_ROWS) {
                offset = next
                continue
            }
            return SessionResult.Success(
                UsageAnswer.Report(read.connection, at, buckets, joined, cut = next != null)
            )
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
    val active = rows.filter { it.turns > 0 }
    val priced = active.firstOrNull()?.priced ?: UsagePriced.UNPRICED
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
        if (active.all { it.priced == priced }) priced else UsagePriced.MIXED,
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

/** The bucket of these that starts nearest to [at], or null when none is within half a bucket. */
internal fun List<Long>.nearest(at: Long): Int? {
    val index = indices.minByOrNull { abs(this[it] - at) } ?: return null
    val length = if (size > 1) this[1] - this[0] else DAY
    return index.takeIf { abs(this[index] - at) * 2 <= length }
}

/**
 * Each agent's amount per bucket of [buckets]: tokens, or cost in dollars. Agents sorted by id. A
 * report read earlier has other buckets, so its amounts go to the nearest ones, and those before
 * the first are left out.
 */
internal fun trends(
    reports: Collection<UsageAnswer.Report>,
    buckets: List<Long>,
    tokens: Boolean,
): List<Pair<String, List<Double>>> {
    val values = sortedMapOf<String, DoubleArray>()
    for (answer in reports) {
        val places = answer.buckets.map(buckets::nearest)
        for (trend in answer.report.trend.orEmpty()) {
            if (trend.tokens.size != places.size) continue
            val row = values.getOrPut(trend.agent) { DoubleArray(buckets.size) }
            places.forEachIndexed { i, place ->
                if (place != null)
                    row[place] +=
                        if (tokens) trend.tokens[i].toDouble()
                        else trend.costMicros[i].toDouble() / 1e6
            }
        }
    }
    return values.map { (agent, row) -> agent to row.toList() }
}

internal fun agentAmounts(
    lines: List<Pair<String, List<Double>>>,
    day: Int?,
    tokens: Boolean,
    name: (String) -> String = ::usageAgentName,
) =
    lines
        .map { (agent, values) ->
            val value = if (day == null) values.sum() else values[day]
            agent to if (tokens) value else Math.rint(value * 1e6) / 1e6
        }
        .sortedWith(
            compareByDescending<Pair<String, Double>> { it.second }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { name(it.first) }
        )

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

private fun Reading.holds() = current && entry.state == LimitState.OK

/** The accounts the readings cover, one plan each, sorted by agent name. */
internal fun accounts(
    readings: List<Reading>,
    name: (String) -> String = ::usageAgentName,
): List<Plan> {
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
        val current = reading.holds()
        val better =
            prior == null ||
                if (current != prior.reading.holds()) current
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
                best.reading.holds(),
                best.reading,
            )
        }
        .sortedBy { name(it.agent) }
}

internal data class ResetCredit(
    val kind: String,
    val batches: Map<Long?, Long>,
    val handle: String?,
) {
    val count = batches.values.sum()
    val name =
        when (kind) {
            "session" -> "5h"
            "weekly" -> "weekly"
            "fable" -> "Fable"
            else -> "full"
        }
    val label =
        "$count " + (if (kind == "full") "" else "$name ") + if (count == 1L) "reset" else "resets"

    fun usable(plan: Plan) =
        handle != null ||
            (kind == "full" &&
                plan.limits.banked == count &&
                plan.limits.credits.orEmpty().none { it.handle != null })
}

internal fun credits(plan: Plan, now: Long): List<ResetCredit> {
    val grants =
        plan.limits.credits
            ?: listOfNotNull(
                plan.limits.banked
                    ?.takeIf { it > 0 && plan.agent != "claudecode" }
                    ?.let { LimitCredit("full", null, it) }
            )
    val available =
        grants
            .filter { it.count > 0 && (it.expiresAt ?: Long.MAX_VALUE) > now }
            .sortedBy { it.expiresAt ?: Long.MAX_VALUE }
            .groupBy { it.kind }
    return listOf("session", "weekly", "fable", "full").mapNotNull { kind ->
        val group = available[kind] ?: return@mapNotNull null
        ResetCredit(
            kind,
            group.groupBy { it.expiresAt }.mapValues { (_, batch) -> batch.sumOf { it.count } },
            group.firstNotNullOfOrNull { it.handle },
        )
    }
}
