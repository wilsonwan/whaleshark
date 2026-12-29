package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.LimitChoice
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.UsageReport
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext

private const val MOST_ROWS = 2000

/**
 * Gives the first figures, including an unfinished scan, then the complete breakdown. A null
 * invalidates earlier answers when prices change between pages.
 */
internal fun MachineSessions.usageReports(
    connection: Connected,
    range: UsageRange,
    at: Long,
    zone: ZoneId,
) =
    flow<SessionResult<UsageAnswer.Report>?> {
            val buckets = usageRange(range.days, at, zone)
            val rows = ArrayList<UsageRow>()
            var first: UsageReport? = null
            var offset = 0L
            var restarted = false
            fun answer(report: UsageReport, cut: Boolean = false) =
                SessionResult.Success(UsageAnswer.Report(connection, at, buckets, report, cut))
            while (true) {
                val result =
                    actions.usageReport(
                        connection,
                        buckets.first(),
                        at + 1,
                        buckets,
                        range.by,
                        range.agent,
                        offset,
                    )
                val report =
                    when (result) {
                        is SessionResult.Failure -> {
                            emit(result)
                            return@flow
                        }
                        is SessionResult.Success -> result.value
                    }
                val head = first ?: report
                if (head.pricesAsOf != report.pricesAsOf || head.overridden != report.overridden) {
                    emit(null)
                    if (restarted) {
                        emit(
                            SessionResult.Failure(
                                "Prices changed again. Refresh usage to try again."
                            )
                        )
                        return@flow
                    }
                    restarted = true
                    rows.clear()
                    first = null
                    offset = 0L
                    delay(USAGE_SCAN_PAUSE_MS)
                    continue
                }
                if (report.scanning) {
                    emit(answer(first?.copy(scanning = true) ?: report))
                    delay(USAGE_SCAN_PAUSE_MS)
                    continue
                }
                val room = MOST_ROWS - rows.size
                rows.addAll(if (report.rows.size <= room) report.rows else report.rows.take(room))
                val next = report.next
                if (
                    next == null ||
                        next <= offset ||
                        rows.size >= MOST_ROWS ||
                        report.rows.isEmpty()
                ) {
                    val complete =
                        if (first == null) head else head.copy(rows = rows.toList(), next = next)
                    emit(answer(complete, cut = next != null || report.rows.size > room))
                    return@flow
                }
                if (first == null) {
                    first = report
                    emit(answer(report))
                }
                offset = next
            }
        }
        .flowOn(worker)

internal suspend fun MachineSessions.readUsageLimits(
    connection: Connected,
    refresh: Boolean,
    previous: UsageAnswer.Limits?,
    clock: () -> Long,
): SessionResult<UsageAnswer.Limits> =
    withContext(worker) {
        when (val result = actions.usageLimits(connection, refresh)) {
            is SessionResult.Failure -> result
            is SessionResult.Success -> {
                val entries =
                    result.value.map { entry ->
                        if (entry.choice == LimitChoice.NO) {
                            if (entry.state == LimitState.OK)
                                return@map entry.copy(spendReset = false, resetId = null)
                            return@map entry.copy(
                                state = LimitState.MISSING,
                                limits = null,
                                readAt = null,
                                spendReset = false,
                                resetId = null,
                            )
                        }
                        if (
                            entry.state != LimitState.WAITING ||
                                entry.limits != null ||
                                entry.choice != null
                        )
                            return@map entry
                        val old =
                            previous?.entries?.firstOrNull {
                                it.agent == entry.agent && it.limits != null
                            } ?: return@map entry
                        entry.copy(
                            limits = old.limits,
                            readAt = old.readAt,
                            resetId = null,
                            spendReset = false,
                        )
                    }
                SessionResult.Success(UsageAnswer.Limits(connection, clock(), entries))
            }
        }
    }
