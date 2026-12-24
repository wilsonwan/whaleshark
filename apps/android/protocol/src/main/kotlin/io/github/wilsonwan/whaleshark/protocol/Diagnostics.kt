package io.github.wilsonwan.whaleshark.protocol

import kotlin.math.log2
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val DIAGNOSTICS_FEATURE = "diagnostics"
const val RECORD_FEATURE = "record"
const val MAX_EXPORT_HOURS = 168

/**
 * [DAY] is this hour and the 23 before it, [WEEK] is today and the six days before it, and [UPDATE]
 * is since the server got its last new version.
 */
enum class ReportRange(val wire: String) {
    DAY("day"),
    WEEK("week"),
    UPDATE("update"),
}

/**
 * Where the time of a turn went: [AGENT] is the agent itself, [FIRST] is until its first word, and
 * [PERSON] is while it waited for a person.
 */
enum class TurnPart {
    AGENT,
    TESTS,
    TOOLS,
    FIRST,
    PERSON,
}

/** Milliseconds. A part that is left out took none. */
typealias PartTimes = Map<TurnPart, Double>

/** [title] is a plain sentence, and [ask] is a message for an agent on that computer. */
sealed interface Finding {
    val title: String
    val ask: String

    /** [before] is how often it failed so in the 7 days before. */
    data class Failed(
        override val title: String,
        val why: Why,
        val count: Long,
        val before: Long,
        val first: Long,
        val last: Long,
        val cause: String?,
        override val ask: String,
    ) : Finding

    /** [now] and [before] are milliseconds. [since] is when it became so, where that is known. */
    data class Slower(
        override val title: String,
        val part: Part,
        val now: Double,
        val before: Double,
        val since: Long?,
        override val ask: String,
    ) : Finding

    /** [SERVER] is always worth a look, also when it is neither new nor more than before. */
    enum class Why {
        NEW,
        MORE,
        SERVER,
    }

    /** [USUAL] is what half of the times did not pass, and [SLOW_END] what 19 of 20 did not. */
    enum class Part {
        USUAL,
        SLOW_END,
    }
}

/** How many of the measured times fall in a bin, which [lengthBin] numbers. */
data class LengthCount(val bin: Int, val count: Double)

data class TimeInColumn(val ms: Double, val count: Double)

/**
 * Something that is measured again and again. Half of the times were shorter than [usual] and 19 of
 * 20 shorter than [slow], both in milliseconds. [line] has the usual time in each column of the
 * report, or null for a column without one. [before] is null when the 7 days before were too little
 * to compare with, and [slower] is null unless it is among the findings.
 */
data class MeasuredThing(
    val key: String,
    val name: String,
    val count: Double,
    val usual: Double,
    val slow: Double,
    val bins: List<LengthCount>,
    val line: List<TimeInColumn?>,
    val before: Before?,
    val slower: Slower?,
) {
    data class Before(val usual: Double, val bins: List<LengthCount>)

    data class Slower(val name: String, val times: Double)
}

/** [bars] are from and to, in milliseconds from the start of the turn. */
data class TurnStep(
    val part: TurnPart,
    val name: String,
    val ms: Double,
    val bars: List<Pair<Double, Double>>,
)

/** [parts] add up to [ms], and so do the times of [steps]. */
data class LongTurn(
    val session: String,
    val start: Long,
    val ms: Double,
    val running: Boolean,
    val parts: PartTimes,
    val steps: List<TurnStep>,
)

data class TimeColumn(val start: Long, val parts: PartTimes)

/**
 * What one computer's record says. [compared] is false when it tells too little of the days before
 * to say what is new or slower. The worst of [findings] and the longest of [turns] come first.
 */
data class DiagnosticsReport(
    val from: Long,
    val to: Long,
    val recordFrom: Long?,
    val compared: Boolean,
    val findings: List<Finding>,
    val columns: List<TimeColumn>,
    val things: List<MeasuredThing>,
    val turns: List<LongTurn>,
)

/** [hours] is less than asked when the text of all of them would be too long. */
data class ExportedRecord(val text: String, val hours: Double)

private const val BINS_PER_DOUBLING = 8

fun lengthBin(ms: Double) = (log2(maxOf(ms, 1.0)) * BINS_PER_DOUBLING).roundToInt()

/** The length in the middle of a bin, in milliseconds. */
fun binLength(bin: Int) = 2.0.pow(bin.toDouble() / BINS_PER_DOUBLING)

private fun readAmount(value: JsonElement, path: String): Double {
    val number = (value as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()
    if (number == null || !number.isFinite() || number < 0) invalid(path, "expected a number")
    return number
}

private fun Fields.amount(key: String) = readAmount(required(key), at(key))

private fun Fields.pairs(key: String) =
    array(key).mapIndexed { i, value ->
        val path = "${at(key)}[$i]"
        val pair = readArray(value, path)
        if (pair.size != 2) invalid(path, "expected two numbers")
        pair to path
    }

private fun Fields.bins(key: String) =
    pairs(key).map { (pair, path) ->
        val bin = readCount(pair[0], "$path[0]")
        if (bin > Int.MAX_VALUE) invalid("$path[0]", "expected a bin")
        LengthCount(bin.toInt(), readAmount(pair[1], "$path[1]"))
    }

private fun Fields.parts(): PartTimes {
    val parts = fields("parts")
    return TurnPart.entries
        .mapNotNull { part ->
            parts.optional(part.name.lowercase(), ::readAmount)?.let { part to it }
        }
        .toMap()
}

private fun readFinding(f: Fields): Finding =
    when (f.one("kind", "failed", "slower")) {
        "failed" ->
            Finding.Failed(
                f.string("title"),
                f.enum("why"),
                f.count("count"),
                f.count("before"),
                f.count("first"),
                f.count("last"),
                f.optional("cause", ::readString),
                f.string("ask"),
            )
        else ->
            Finding.Slower(
                f.string("title"),
                f.enum("part"),
                f.amount("now"),
                f.amount("before"),
                f.optional("since", ::readCount),
                f.string("ask"),
            )
    }

private fun readThing(f: Fields) =
    MeasuredThing(
        f.string("key"),
        f.string("name"),
        f.amount("count"),
        f.amount("usual"),
        f.amount("slow"),
        f.bins("bins"),
        f.array("line").mapIndexed { i, value ->
            val path = "${f.at("line")}[$i]"
            if (value == JsonNull) null
            else
                Fields(readObject(value, path), path).let {
                    TimeInColumn(it.amount("ms"), it.amount("count"))
                }
        },
        f.optional("before") { _, _ ->
            f.fields("before").let { MeasuredThing.Before(it.amount("usual"), it.bins("bins")) }
        },
        f.optional("slower") { _, _ ->
            f.fields("slower").let { MeasuredThing.Slower(it.string("name"), it.amount("times")) }
        },
    )

private fun readStep(f: Fields) =
    TurnStep(
        f.enum("part"),
        f.string("name"),
        f.amount("ms"),
        f.pairs("bars").map { (pair, path) ->
            readAmount(pair[0], "$path[0]") to readAmount(pair[1], "$path[1]")
        },
    )

private fun readTurn(f: Fields) =
    LongTurn(
        f.text("session", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
        f.count("start"),
        f.amount("ms"),
        f.boolean("running"),
        f.parts(),
        f.list("steps", read = ::readStep),
    )

internal fun readDiagnosticsReport(f: Fields) =
    DiagnosticsReport(
        f.count("from"),
        f.count("to"),
        f.optional("recordFrom", ::readCount),
        f.boolean("compared"),
        f.list("findings", read = ::readFinding),
        f.list("columns") { TimeColumn(it.count("start"), it.parts()) },
        f.list("things", read = ::readThing),
        f.list("turns", read = ::readTurn),
    )

internal fun readExportedRecord(f: Fields) = ExportedRecord(f.string("text"), f.amount("hours"))

/** What was slow or failed on that computer. Its days and hours begin by [zone]. */
fun diagnosticsReport(range: ReportRange, zone: String) =
    SessionCall(
        SessionMethods.recordReport,
        buildJsonObject {
            require(zone.length in 1..64)
            put("range", range.wire)
            put("zone", zone)
        },
    )

/** The record of the last [hours] as text to pass on, without ids or names. */
fun exportRecord(hours: Int) =
    SessionCall(
        SessionMethods.recordExport,
        buildJsonObject {
            require(hours in 1..MAX_EXPORT_HOURS)
            put("hours", hours)
        },
    )
