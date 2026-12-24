package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.MAX_SCHEDULE_NAME
import io.github.wilsonwan.whaleshark.protocol.scheduleDays
import java.util.Locale

/**
 * When something should run, as a person wrote it. What they did not write is null. The [minutes]
 * from one run to the next come without days and times. The words stand from [start] to [end].
 */
internal data class SaidTime(
    val days: List<String>?,
    val times: List<String>?,
    val minutes: Int?,
    val start: Int,
    val end: Int,
) {
    fun sameTime(other: SaidTime) =
        days == other.days && times == other.times && minutes == other.minutes
}

private class Token(val text: String, val start: Int, val end: Int)

private enum class DayPart {
    MORNING,
    AFTERNOON,
    EVENING,
    NIGHT;

    /** Null when an hour that was said like this can not be in this part of the day. */
    fun hour(said: Int): Int? =
        when (this) {
            MORNING -> said.takeIf { it < NOON }
            AFTERNOON ->
                when (said) {
                    in 1..6 -> said + NOON
                    in NOON..18 -> said
                    else -> null
                }
            EVENING ->
                when (said) {
                    in 4..11 -> said + NOON
                    in 16..23 -> said
                    else -> null
                }
            NIGHT ->
                when (said) {
                    in 0..5,
                    in 18..23 -> said
                    in 7..11 -> said + NOON
                    NOON -> 0
                    else -> null
                }
        }
}

/** A [short] one has no minutes, such as "at 8". */
private class Clock(val hour: Int, val minute: Int, val half: String?, val short: Boolean) {
    /** Null when it is not certain which half of the day is meant. */
    fun time(part: DayPart?): String? {
        val at =
            when {
                half != null ->
                    if (hour in 1..NOON) hour % NOON + (if (half == "pm") NOON else 0) else null
                part != null -> part.hour(hour)
                short && hour in 1..6 -> null
                else -> hour
            }
        if (at == null || at > 23 || minute > 59) return null
        return "%02d:%02d".format(Locale.ROOT, at, minute)
    }
}

/** The [next] is the token after the phrase. */
private class Phrase(
    val next: Int,
    val days: List<String>? = null,
    val times: List<String>? = null,
    val minutes: Int? = null,
)

private class Days(val days: List<String>, val next: Int, val part: DayPart? = null)

private class DayList(val days: List<String>, val repeats: Boolean, val next: Int)

private class Clocks(val clocks: List<Clock>, val part: DayPart?, val next: Int)

private const val NOON = 12
private const val READ_LENGTH = 1_000
private const val SHORTEST = 15
private const val LONGEST = 10_080

private val tokenPattern =
    Regex(
        """[ap]\.m\b\.?|o['’]clock|\d{1,2}[:.]\d{2}(?!\d)|\d+|\p{L}+(?:['’]\p{L}+)?|\n|\S""",
        RegexOption.IGNORE_CASE,
    )
private val clockPattern = Regex("""(\d{1,2})(?:[:.](\d{2}))?""")
private val sentenceEnds = setOf(".", "!", "?", "\n")

private fun words(text: String) = text.split(" ").toSet()

private val dayWords =
    scheduleDays.zip(
        listOf(
            words("mon monday mondays"),
            words("tue tues tuesday tuesdays"),
            words("wed wednesday wednesdays"),
            words("thu thur thurs thursday thursdays"),
            words("fri friday fridays"),
            words("sat saturday saturdays"),
            words("sun sunday sundays"),
        )
    )
private val weekend = listOf("sat", "sun")
private val workdays = scheduleDays - weekend.toSet()
private val dayParts = DayPart.entries.associateBy { it.name.lowercase(Locale.ROOT) }
private val numbers =
    mapOf(
        "one" to 1,
        "two" to 2,
        "three" to 3,
        "four" to 4,
        "six" to 6,
        "eight" to 8,
        "ten" to 10,
        "twelve" to 12,
        "fifteen" to 15,
        "twenty" to 20,
        "thirty" to 30,
    )
private val minuteWords = words("minutes minute mins min")
private val hourWords = words("hours hour hrs hr h")
private val everyWords = words("every each")
private val and = words("and &")
private val rangeWords = words("to - – through thru until till")
private val commands = words("run do start repeat")
private val pronouns = words("this it")

/** Words after a time that say more about when than is understood here. */
private val furtherWords =
    words(
        "except excluding but until till from of to through thru between starting beginning before " +
            "after around in on at or every each daily weekly monthly hourly yearly tomorrow " +
            "today tonight yesterday if unless when while during for only once twice not next " +
            "last this am pm utc gmt cet cest est edt cst cdt mst mdt pst pdt bst ist"
    )
private val pauses = words(", : ; - – —")

/** Words in a sentence after which a time at its end may belong to something else. */
private val otherSubjects =
    words(
        "that which whether if unless why who whose where when because since while how not never " +
            "don't don’t"
    )

/** Words right before a time that then belongs to something else. */
private val otherVerbs =
    words(
        "of for per run runs running ran scheduled start starts starting started happen happens " +
            "fail fails failing failed sent triggered is are was were be been"
    )

private fun dayOf(word: String) = dayWords.find { word in it.second }?.first

private class SentenceReader(private val tokens: List<Token>) {
    private fun at(index: Int) = tokens.getOrNull(index)?.text ?: "\n"

    fun sentenceEnd(from: Int): Int {
        var index = from
        while (index < tokens.size && at(index) !in sentenceEnds) index++
        return index
    }

    /** A list or a range of days, such as "Monday, Wednesday and Friday" or "Mon-Fri". */
    private fun dayList(from: Int): DayList? {
        val first = dayOf(at(from)) ?: return null
        val last = if (at(from + 1) in rangeWords) dayOf(at(from + 2)) else null
        if (last != null) {
            val start = scheduleDays.indexOf(first)
            val count = (scheduleDays.indexOf(last) - start).mod(scheduleDays.size) + 1
            val days = List(count) { scheduleDays[(start + it) % scheduleDays.size] }
            return DayList(days, repeats = true, from + 3)
        }
        val days = mutableListOf(first)
        var repeats = at(from).endsWith("days")
        var next = from + 1
        while (true) {
            var after = next
            if (at(after) == ",") after++
            if (at(after) in and) after++
            val day = if (after > next) dayOf(at(after)) else null
            if (day == null) return DayList(days, repeats, next)
            days += day
            repeats = repeats || at(after).endsWith("days")
            next = after + 1
        }
    }

    private fun days(from: Int): Days? {
        var index = if (at(from) == "on") from + 1 else from
        val word = at(index)
        when {
            word == "daily" || word == "everyday" -> return Days(scheduleDays, index + 1)
            word == "weekdays" || word == "workdays" -> return Days(workdays, index + 1)
            word == "weekends" -> return Days(weekend, index + 1)
            (word == "working" || word == "week") && at(index + 1) == "days" ->
                return Days(workdays, index + 2)
        }
        var repeats = word in everyWords
        if (repeats) index++
        val unit = at(index)
        if (word == "weekly" || repeats && unit == "week") {
            if (at(index + 1) != "on") return null
            repeats = true
            index += 2
        } else if (repeats) {
            val part = dayParts[unit]
            when {
                unit == "day" -> return Days(scheduleDays, index + 1)
                unit == "weekday" || unit == "workday" -> return Days(workdays, index + 1)
                (unit == "working" || unit == "week") && at(index + 1) == "day" ->
                    return Days(workdays, index + 2)
                unit == "weekend" -> return Days(weekend, index + 1)
                part != null -> return Days(scheduleDays, index + 1, part)
            }
        }
        val list = dayList(index)?.takeIf { repeats || it.repeats } ?: return null
        val part = dayParts[at(list.next)]
        return Days(list.days, if (part == null) list.next else list.next + 1, part)
    }

    private fun clock(from: Int): Pair<Clock, Int>? {
        val word = at(from)
        if (word == "noon" || word == "midday")
            return Clock(NOON, 0, null, short = false) to from + 1
        if (word == "midnight") return Clock(0, 0, null, short = false) to from + 1
        val (hour, minute) = clockPattern.matchEntire(word)?.destructured ?: return null
        val after = at(from + 1).replace(".", "")
        val half = after.takeIf { it == "am" || it == "pm" }
        val named = half != null || after == "o'clock" || after == "o’clock"
        val clock = Clock(hour.toInt(), minute.toIntOrNull() ?: 0, half, minute.isEmpty())
        return clock to from + if (named) 2 else 1
    }

    private fun clocks(from: Int, afterDays: Boolean): Clocks? {
        val said = at(from) == "at" || at(from) == "@"
        val (first, end) = clock(if (said) from + 1 else from) ?: return null
        if (!said && !(afterDays && (!first.short || first.half != null))) return null
        val clocks = mutableListOf(first)
        var next = end
        while (true) {
            var after = next
            if (at(after) == ",") after++
            if (at(after) in and) after++
            if (after > next && at(after) == "at") after++
            val (more, moreEnd) = (if (after > next) clock(after) else null) ?: break
            if (more.short && more.half == null) break
            clocks += more
            next = moreEnd
        }
        val part = dayParts[at(next + 2)]
        return when {
            at(next) == "at" && at(next + 1) == "night" -> Clocks(clocks, DayPart.NIGHT, next + 2)
            at(next) == "in" && at(next + 1) == "the" && part != null ->
                Clocks(clocks, part, next + 3)
            else -> Clocks(clocks, null, next)
        }
    }

    private fun interval(from: Int): Phrase? {
        val word = at(from)
        if (word == "hourly") return Phrase(from + 1, minutes = 60)
        if (word !in everyWords) return null
        val next = at(from + 1)
        if (next == "hour") return Phrase(from + 2, minutes = 60)
        if (next == "half") {
            val unit = if (at(from + 2) == "an" || at(from + 2) == "a") from + 3 else from + 2
            return if (at(unit) == "hour") Phrase(unit + 1, minutes = 30) else null
        }
        val count = next.takeIf { it.length <= 5 }?.toIntOrNull() ?: numbers[next] ?: return null
        val unit = at(from + 2)
        val minutes =
            when (unit) {
                in minuteWords -> count
                in hourWords -> count * 60
                else -> return null
            }
        return if (minutes in SHORTEST..LONGEST) Phrase(from + 3, minutes = minutes) else null
    }

    private fun daysAndTimes(from: Int): Phrase? {
        var days = days(from)
        var index = days?.next ?: from
        if (days != null && at(index) == "," && at(index + 1) == "at") index++
        val clocks = clocks(index, days != null)
        if (clocks != null) index = clocks.next else if (days != null) index = days.next
        if (days == null) {
            days = days(index)
            if (days != null) index = days.next
        }
        if (days == null && clocks == null) return null
        if (days?.part != null && clocks?.part != null && days.part != clocks.part) return null
        val part = clocks?.part ?: days?.part
        if (clocks == null && part != null && part != DayPart.MORNING) return null
        val times = clocks?.clocks?.map { it.time(part) ?: return null }?.distinct()
        return Phrase(index, days?.let { scheduleDays.filter(it.days::contains) }, times)
    }

    private fun startsTime(index: Int): Boolean {
        val word = at(index)
        return word[0] in '0'..'9' || dayOf(word) != null || word in furtherWords
    }

    /** Whether the words after a phrase leave what it says as it is. */
    private fun complete(next: Int): Boolean {
        val word = at(next)
        return when {
            word in sentenceEnds -> true
            word in pauses || word == "and" -> !startsTime(next + 1)
            else -> word[0].isLetter() && !startsTime(next)
        }
    }

    private fun phrase(from: Int) =
        (interval(from) ?: daysAndTimes(from))?.takeIf { complete(it.next) }

    private fun atStart(from: Int): Phrase? {
        var index = if (at(from) == "please") from + 1 else from
        if (at(index) in commands) {
            index++
            if (at(index) in pronouns) index++
        }
        return phrase(index)
    }

    private fun atEnd(from: Int, end: Int): Pair<Int, Phrase>? {
        for (index in from + 1 until end) {
            val before = at(index - 1)
            if (before in otherSubjects) return null
            if (before in otherVerbs) continue
            val phrase = phrase(index)?.takeIf { it.next == end } ?: continue
            if (phrase.minutes != null || phrase.days != null && phrase.times != null)
                return index to phrase
        }
        return null
    }

    fun read(from: Int, end: Int): SaidTime? {
        val (first, phrase) = atStart(from)?.let { from to it } ?: atEnd(from, end) ?: return null
        return SaidTime(
            phrase.days,
            phrase.times,
            phrase.minutes,
            tokens[first].start,
            tokens[phrase.next - 1].end,
        )
    }
}

/**
 * Reads when something should run out of a message in English. It answers only when the words can
 * mean one thing, and stand at the start or the end of a sentence. An hour from 1 to 6 without
 * minutes needs a word that says which half of the day it is in. It looks at the whole sentences in
 * the first 1,000 characters.
 */
internal fun readSentence(text: String): SaidTime? {
    val tokens =
        tokenPattern
            .findAll(text.take(READ_LENGTH))
            .map { Token(it.value.lowercase(Locale.ROOT), it.range.first, it.range.last + 1) }
            .toList()
    val reader = SentenceReader(tokens)
    val found = mutableListOf<SaidTime>()
    var from = 0
    while (from < tokens.size) {
        val end = reader.sentenceEnd(from)
        if (end == tokens.size && text.length > READ_LENGTH) break
        if (end > from) reader.read(from, end)?.let(found::add)
        from = end + 1
    }
    return found.firstOrNull()?.takeIf { first -> found.all(first::sameTime) }
}

private val sentenceBreak = Regex("""[.!?](?=\s|$)|\n""")
private val spaces = Regex("""[\p{Cc}\s]+""")
private val edges = Regex("""^[ ,:;–—-]+|[ ,:;–—-]+$""")
private val opening = Regex("""^(?:and|then|please) """, RegexOption.IGNORE_CASE)

/** A name for what [text] asks, from its first sentence and without the words of [reading]. */
internal fun nameFrom(text: String, reading: SaidTime?): String {
    val rest = if (reading == null) text else text.replaceRange(reading.start, reading.end, "\n")
    val name =
        rest
            .split(sentenceBreak)
            .map { it.replace(spaces, " ").replace(edges, "").replace(opening, "") }
            .find { it.isNotEmpty() } ?: "Automation"
    val capital = name.replaceFirstChar { it.uppercase(Locale.ROOT) }
    if (capital.codePointCount(0, capital.length) <= MAX_SCHEDULE_NAME) return capital
    val cut = capital.substring(0, capital.offsetByCodePoints(0, MAX_SCHEDULE_NAME - 1))
    val space = cut.lastIndexOf(' ')
    return (if (space > MAX_SCHEDULE_NAME / 2) cut.substring(0, space) else cut) + "…"
}
