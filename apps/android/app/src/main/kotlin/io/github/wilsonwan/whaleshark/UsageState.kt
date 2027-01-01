package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AccountLimits
import io.github.wilsonwan.whaleshark.protocol.AgentLimits
import io.github.wilsonwan.whaleshark.protocol.LimitChoice
import io.github.wilsonwan.whaleshark.protocol.LimitCredit
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.protocol.RESET_ID
import io.github.wilsonwan.whaleshark.protocol.SpeedCost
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
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class UsageMetric(val label: String) {
    COST("Cost"),
    TOKENS("Tokens"),
    LIMITS("Limits"),
}

internal val usageRanges = listOf(1, 7, 30, 90)

internal fun rangeLabel(days: Int) = if (days == 1) "24h" else "${days}d"

/** A connection the page reads from. */
internal data class UsageSource(val id: String, val name: String, val sessions: MachineSessions) {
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
    val revision: Any

    /** A [cut] report has only the first rows of its breakdown. */
    class Report(
        override val connection: Connected,
        override val at: Long,
        val buckets: List<Long>,
        val report: UsageReport,
        val cut: Boolean,
    ) : UsageAnswer {
        override val revision = Any()
        override val size =
            report.rows.size + report.trend.orEmpty().sumOf { it.tokens.size + 1 } + 1
        val prices = report.pricesAsOf to report.overridden
        val used =
            report.totals.turns > 0 ||
                report.rows.isNotEmpty() ||
                report.totals.tokens.signum() > 0 ||
                report.totals.costMicros.signum() > 0 ||
                report.trend.orEmpty().any { line ->
                    line.tokens.any { it.signum() > 0 } || line.costMicros.any { it.signum() > 0 }
                }
    }

    class Limits(
        override val connection: Connected,
        override val at: Long,
        val entries: List<AgentLimits>,
    ) : UsageAnswer {
        override val revision = Any()
        val windows = entries.flatMap { it.limits?.windows.orEmpty() }
        override val size =
            entries.size + windows.size + entries.sumOf { it.limits?.credits.orEmpty().size } + 1
        val pending = entries.filter { it.state == LimitState.WAITING }.map { it.agent }.toSet()
        val waiting = pending.isNotEmpty()
        val denied = entries.filter { it.choice == LimitChoice.NO }.map { it.agent }.toSet()
    }
}

internal fun AgentLimits.stillBefore(reset: Long?, duringRead: LongRange = LongRange.EMPTY) =
    state == LimitState.OK &&
        limits?.windows?.any {
            val end = it.resetsAt ?: return@any false
            (end == reset || end in duringRead) && (readAt ?: Long.MAX_VALUE) < end
        } == true

/** The last answer of one connection to the question on the page, and how it stands. */
internal class UsageShown(
    val source: UsageSource,
    val connection: Connected?,
    val answer: UsageAnswer?,
    val failure: String?,
    val scanning: Boolean,
    val old: Boolean = false,
    val refreshing: Boolean = false,
) {
    /** Whether the answer came over the connection there is now. */
    val current
        get() = connection != null && answer?.connection === connection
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
        val saved = memory[question]
        val balance = saved?.answer as? UsageAnswer.Limits
        return when {
            RESET_ID !in connection.features -> "Update the server to use resets"
            entry.state == LimitState.WAITING -> "Updating limits…"
            !entry.spendReset -> "Resets unavailable for this agent"
            plan.limits.accountKey == null -> "Account not identified"
            attempt?.pending == true -> "Using reset…"
            !plan.current ||
                !known(source.sessions) ||
                saved?.failure?.connection === connection ||
                balance == null ||
                balance.connection !== connection ||
                balance.entries.none { it === entry } -> "Refresh limits to use a reset"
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
        if (unavailable(plan, source) != null) return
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
            if (attempts[plan.key] !== attempt) return@launch
            if (sessions in visible && range == null) {
                stop(sessions)
                sessions.connection?.let {
                    asked[sessions] = it
                    start(question, it, refresh = true)
                }
            }
        }
    }

    private class Read(val question: UsageQuestion, val connection: Connected) {
        var scanning by mutableStateOf(false)
        var retryingAgents by mutableStateOf(emptySet<String>())
        var job: Job? = null
        var pendingReset: Long? = null

        fun waitsFor(agent: String?) =
            agent == null || retryingAgents.isEmpty() || agent in retryingAgents
    }

    private data class View(val range: UsageRange?, val machine: String?)

    val customLimits = CustomLimitReads(clock)
    private val memory = UsageMemory()
    private val reads = mutableStateMapOf<MachineSessions, Read>()

    private class Watch(sessions: MachineSessions) {
        var directory = sessions.link.directory.snapshot.value
        var origin = sessions.usageOrigin()
        var job: Job? = null
        var prices: Pair<String?, Long>? = null
        var denied = emptySet<String>()
    }

    private val watches = mutableMapOf<MachineSessions, Watch>()
    var revision by mutableIntStateOf(0)
        private set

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
    private var sources = emptyList<UsageSource>()
    private var visible = emptySet<MachineSessions>()
    private var labels = UsageLabels()
    private val asked = mutableMapOf<MachineSessions, Connected>()

    val loading: Boolean
        get() = memory.preparing || reads.values.any { it.waitsFor(agent) }

    /** How many rows and chart points are kept. */
    val kept
        get() = memory.kept

    val answerCount
        get() = memory.count

    val range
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
    fun shown(sources: List<UsageSource>): List<UsageShown> {
        val selectedRange = range
        return sources.chosen().map { source ->
            val question = UsageQuestion(source.sessions, selectedRange)
            val connection = source.connection
            val entry = memory[question]?.takeIf { known(source.sessions) }
            val failure = entry?.failure?.takeIf { it.connection === connection }
            val read =
                reads[source.sessions]?.takeIf {
                    it.question == question && it.connection === connection
                }
            UsageShown(
                source,
                connection,
                entry?.answer,
                failure?.message,
                read?.scanning == true ||
                    (entry?.answer as? UsageAnswer.Report)?.report?.scanning == true,
                old = failure?.old == true,
                refreshing = entry?.answer != null && read?.waitsFor(agent) == true,
            )
        }
    }

    fun page(shown: List<UsageShown>) = memory.page(range, shown)

    private val positions = linkedMapOf<UsagePlace, Pair<Int, Int>>()

    fun position(place: UsagePlace) = positions[place]

    fun rememberPosition(place: UsagePlace, index: Int, offset: Int) {
        positions.remove(place)
        positions[place] = index to offset
        if (positions.size > MOST_ANSWERS) positions.remove(positions.keys.first())
    }

    private fun prepare() {
        if (view == View(range, machine)) memory.prepare(range, shown(sources), labels, clock())
    }

    /**
     * Asks each chosen connection again when what is asked changed, when that connection is new, or
     * always with [refresh]. The last answers stay until new ones arrive.
     */
    fun observe(
        sources: List<UsageSource>,
        refresh: Boolean = false,
        labels: UsageLabels = this.labels,
    ) {
        val chosen = sources.chosen()
        val next = View(range, machine)
        if (next != view) asked.clear()
        this.sources = sources
        this.labels = labels
        view = next
        val selected = chosen.map { it.sessions }.toSet()
        for (sessions in reads.keys - selected) stop(sessions)
        for (sessions in visible - selected) sessions.outside.stopReading()
        visible = selected
        for (sessions in selected) watch(sessions)
        customLimits.observe(if (range == null && agent == null) chosen else emptyList(), refresh)
        memory.show(selected.map { UsageQuestion(it, next.range) }.toSet())
        prepare()
        for (source in chosen) {
            val sessions = source.sessions
            val question = UsageQuestion(sessions, next.range)
            val connection = source.connection
            val running = reads[sessions]
            val reading = running?.question == question && running.connection === connection
            if (!reading) stop(sessions)
            if (connection == null) {
                asked.remove(sessions)
                sessions.outside.stopReading()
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

    private fun known(sessions: MachineSessions): Boolean {
        val watch = watches[sessions] ?: return false
        return if (watch.directory === sessions.link.directory.snapshot.value)
            watch.origin.choices == sessions.outside.answers
        else watch.origin == sessions.usageOrigin()
    }

    private fun watch(sessions: MachineSessions) {
        val existing = watches[sessions]
        if (existing != null) {
            checkOrigin(sessions, existing)
            return
        }
        val watch = Watch(sessions)
        watches[sessions] = watch
        watch.job =
            sessions.scope.launch {
                sessions.link.directory.snapshot.collect { checkOrigin(sessions, watch) }
            }
    }

    private fun checkOrigin(sessions: MachineSessions, watch: Watch) {
        watch.directory = sessions.link.directory.snapshot.value
        val now = sessions.usageOrigin()
        val before = watch.origin
        if (before == now) return
        watch.origin = now
        if (before.server != now.server || before.epoch != now.epoch) {
            customLimits.forget(sessions)
            attempts.keys.removeAll { attempts[it]?.sessions === sessions }
            answered = answered - sessions
            watch.denied = emptySet()
            sessions.outside.forgetServer()
        }
        invalidate(sessions)
    }

    fun pricesChanged() {
        for (sessions in watches.keys) invalidate(sessions)
    }

    private fun invalidate(sessions: MachineSessions) {
        stop(sessions)
        asked.remove(sessions)
        memory.forget(sessions)
        watches[sessions]?.prices = null
        prepare()
        revision++
    }

    fun refreshLimits(source: UsageSource, reset: Long) {
        val connection = source.connection ?: return
        val sessions = source.sessions
        if (asked[sessions] !== connection || metric != UsageMetric.LIMITS) return
        val read = reads[sessions]
        if (read != null) read.pendingReset = reset
        else start(UsageQuestion(sessions, null), connection, refresh = false, reset = reset)
    }

    fun leave() {
        customLimits.observe(emptyList(), false)
        view = null
        for (sessions in visible) sessions.outside.stopReading()
        visible = emptySet()
        sources = emptyList()
        for (sessions in reads.keys.toList()) stop(sessions)
        asked.clear()
        memory.show(emptySet())
    }

    /** Drops what is kept of every connection but [machines], by the connection's id. */
    fun keepOnly(machines: Map<String, MachineSessions>) {
        val live = machines.values.toSet()
        customLimits.keepOnly(live)
        sources = sources.filter { it.sessions in live }
        if (!live.containsAll(visible)) {
            visible = visible intersect live
            memory.show(visible.map { UsageQuestion(it, view?.range) }.toSet())
        }
        for (sessions in watches.keys - live) {
            watches.remove(sessions)?.job?.cancel()
            sessions.outside.stopReading()
            invalidate(sessions)
        }
        positions.keys.removeAll { it.machine != null && it.machine !in machines }
        answered = answered intersect live
        attempts.keys.removeAll { attempts[it]?.sessions !in live }
        if (machine !in machines) machine = null
    }

    private fun stop(sessions: MachineSessions) {
        reads.remove(sessions)?.job?.cancel()
    }

    private fun current(read: Read): Boolean {
        val sessions = read.question.sessions
        return reads[sessions] === read &&
            sessions.connection === read.connection &&
            read.question.range == range &&
            known(sessions)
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
                    val sessions = question.sessions
                    val range = question.range
                    if (range != null) {
                        sessions
                            .usageReports(connection, range, clock(), labels.zone)
                            .takeWhile { current(read) }
                            .collect { result ->
                                if (result == null) {
                                    read.scanning = false
                                    memory.forget(sessions)
                                    watches[sessions]?.prices = null
                                    prepare()
                                    return@collect
                                }
                                if (memory[question]?.answer == null)
                                    sessions.outside.settle(connection)
                                if (current(read)) finish(read, result)
                            }
                    } else {
                        while (current(read)) {
                            val started = clock()
                            val previous = memory[question]?.answer as? UsageAnswer.Limits
                            val result =
                                sessions.readUsageLimits(connection, refresh, previous, clock)
                            if (previous == null) sessions.outside.settle(connection)
                            if (!current(read)) break
                            finish(read, result)
                            if (result !is SessionResult.Success) break
                            read.retryingAgents = result.value.pending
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

    private suspend fun finish(read: Read, result: SessionResult<UsageAnswer>) {
        val question = read.question
        val sessions = question.sessions
        val watch = watches[sessions] ?: return
        when (result) {
            is SessionResult.Failure -> {
                read.scanning = false
                val failure =
                    UsageFailure(
                        read.connection,
                        result.reportMessage(),
                        old = result.code == "unknown_method",
                    )
                val previous = memory[question]
                memory[question] = UsageEntry(previous?.answer, previous?.single, failure)
            }
            is SessionResult.Success -> {
                val answer = result.value
                when (answer) {
                    is UsageAnswer.Report -> {
                        if (watch.prices != null && watch.prices != answer.prices)
                            memory.forget(sessions)
                        watch.prices = answer.prices
                        read.scanning = answer.report.scanning
                        val saved = memory[question]
                        if (
                            saved != null &&
                                (saved.answer as? UsageAnswer.Report)?.used == true &&
                                (read.scanning && !answer.used ||
                                    answer.report.next != null && !answer.cut && !read.scanning)
                        ) {
                            if (saved.failure != null)
                                memory[question] = UsageEntry(saved.answer, saved.single)
                            return
                        }
                    }
                    is UsageAnswer.Limits -> {
                        if (
                            answer.denied.any {
                                it !in watch.denied && watch.origin.choices?.get(it) != false
                            }
                        )
                            memory.forget(sessions)
                        watch.denied = answer.denied
                    }
                }
                val source = sources.firstOrNull { it.sessions === sessions } ?: return
                val one = UsageShown(source, read.connection, answer, null, read.scanning)
                val names = labels
                val now = clock()
                val page =
                    withContext(sessions.worker) {
                        prepareUsagePage(question.range, listOf(one), names, now)
                    }
                if (!current(read)) return
                if (answer is UsageAnswer.Limits && !answer.waiting)
                    for (attempt in attempts.values) if (
                        attempt.sessions === sessions && !attempt.pending
                    )
                        attempt.checked = true
                memory[question] = UsageEntry(answer, page)
            }
        }
        prepare()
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

internal fun combine(
    rows: List<UsageFigures>,
    standardOnly: Set<UsageFigures> = emptySet(),
): UsageFigures? {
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
        if (rows.none { it.speed != null }) null
        else
            SpeedCost(
                sum { it.speed?.standardCostMicros ?: it.costMicros },
                sum { it.speed?.fastCostMicros ?: BigInteger.ZERO },
                rows.mapNotNull { it.speed?.extraCostMicros }.reduceOrNull(BigInteger::add),
                active.any { it.speed?.partial ?: (it !in standardOnly) },
            ),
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
