package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*

/** What one computer answered. */
internal class ComputerReport(
    val machine: String,
    val name: String,
    val report: DiagnosticsReport,
)

internal class FoundOn(val computer: ComputerReport, val finding: Finding)

internal class TurnOn(val machine: String, val name: String, val turn: LongTurn)

/** [machine] is the computer's name, or null while there is only one. */
internal data class SlowerThing(val name: String, val times: Double, val machine: String?)

/** [line] is by column. [before] is null when it was too little to compare with. */
internal class MergedThing(
    val key: String,
    val name: String,
    val usual: Double,
    val line: List<Double?>,
    val before: Double?,
    val slower: SlowerThing?,
)

/** What several computers told, as one. [young] are those whose record is too young to compare. */
internal class MergedReport(
    val findings: List<FoundOn>,
    val columns: List<TimeColumn>,
    val things: List<MergedThing>,
    val turns: List<TurnOn>,
    val young: List<String>,
) {
    val empty
        get() =
            findings.isEmpty() &&
                things.isEmpty() &&
                turns.isEmpty() &&
                columns.all { it.parts.total == 0.0 }
}

private const val MOST_THINGS = 8
private const val MOST_TURNS = 5
private const val ROUNDING = 1e-9

internal val PartTimes.total
    get() = values.sum()

internal fun List<PartTimes>.added(): PartTimes =
    TurnPart.entries.associateWith { part -> sumOf { it[part] ?: 0.0 } }.filterValues { it > 0 }

/** The value that half of the counts do not pass. */
private fun <T> List<Pair<T, Double>>.middle(): T? {
    var left = sumOf { it.second } / 2
    for ((value, count) in this) {
        left -= count
        if (left <= ROUNDING) return value
    }
    return null
}

private fun List<LengthCount>.usual() =
    sortedBy { it.bin }.map { it.bin to it.count }.middle()?.let(::binLength) ?: 0.0

private class ThingOn(val computer: ComputerReport, val thing: MeasuredThing) {
    fun at(start: Long) =
        computer.report.columns.indexOfFirst { it.start == start }.let(thing.line::getOrNull)
}

private fun merge(found: List<ThingOn>, starts: List<Long>, several: Boolean): MergedThing {
    val first = found.first().thing
    val alone = found.size == 1
    val before = found.mapNotNull { it.thing.before }
    val slower =
        found
            .mapNotNull { on ->
                on.thing.slower?.let {
                    SlowerThing(it.name, it.times, on.computer.name.takeIf { several })
                }
            }
            .maxByOrNull { it.times }
    return MergedThing(
        first.key,
        first.name,
        if (alone) first.usual else found.flatMap { it.thing.bins }.usual(),
        starts.map { start ->
            found.mapNotNull { it.at(start) }.sortedBy { it.ms }.map { it.ms to it.count }.middle()
        },
        when {
            before.size < found.size -> null
            alone -> before.single().usual
            else -> before.flatMap { it.bins }.usual()
        },
        slower,
    )
}

private fun Finding.rank() =
    when (this) {
        is Finding.Failed -> if (why == Finding.Why.SERVER) 0 else 1
        is Finding.Slower -> 2
    }

internal fun merge(reports: List<ComputerReport>): MergedReport {
    val columns =
        reports
            .flatMap { it.report.columns }
            .groupBy { it.start }
            .toSortedMap()
            .map { (start, same) -> TimeColumn(start, same.map { it.parts }.added()) }
    val starts = columns.map { it.start }
    val things =
        reports
            .flatMap { computer -> computer.report.things.map { ThingOn(computer, it) } }
            .sortedBy { !it.thing.key.startsWith("first_word") }
            .groupBy { it.thing.key }
    return MergedReport(
        reports
            .flatMap { computer -> computer.report.findings.map { FoundOn(computer, it) } }
            .sortedBy { it.finding.rank() },
        columns,
        things.values.take(MOST_THINGS).map { merge(it, starts, reports.size > 1) },
        reports
            .flatMap { on -> on.report.turns.map { TurnOn(on.machine, on.name, it) } }
            .sortedByDescending { it.turn.ms }
            .take(MOST_TURNS),
        reports.filter { !it.report.compared }.map { it.name },
    )
}
