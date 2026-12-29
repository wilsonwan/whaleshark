package io.github.wilsonwan.whaleshark.protocol

/** A thread as a text of the person names it: with "@" and its title. */
data class NameableThread(val id: String, val title: String)

/** A name in a text, without its "@", which stands at [start]. The [end] is exclusive. */
data class NamePlace(val start: Int, val end: Int, val name: String)

/** A name in a text and the threads that it fits. With more than one it is not clear. */
data class FoundThreads(val place: NamePlace, val threads: List<NameableThread>)

val NameableThread.nameWithId
    get() = "$title (${id.take(4)})"

/** What stands after "@" for this thread, among [all] threads of its project. */
fun NameableThread.nameAmong(all: List<NameableThread>): String =
    if (all.any { it.id != id && it.title == title }) nameWithId else title

private fun isSpace(point: Int) =
    point in 0x09..0x0D || point == 0xFEFF || Character.isSpaceChar(point)

private val openers =
    setOf(
        Character.START_PUNCTUATION,
        Character.INITIAL_QUOTE_PUNCTUATION,
        Character.FINAL_QUOTE_PUNCTUATION,
    )
private val marks =
    openers +
        setOf(
            Character.CONNECTOR_PUNCTUATION,
            Character.DASH_PUNCTUATION,
            Character.END_PUNCTUATION,
            Character.OTHER_PUNCTUATION,
            Character.MATH_SYMBOL,
            Character.CURRENCY_SYMBOL,
            Character.MODIFIER_SYMBOL,
            Character.OTHER_SYMBOL,
        )
private val numbers =
    setOf(Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER)

private fun Int.isIn(categories: Set<Byte>) = Character.getType(this).toByte() in categories

private fun opens(before: Char) =
    isSpace(before.code) || before in "\"'＂＇" || before.code.isIn(openers)

private fun String.nameEndsAt(at: Int): Boolean {
    if (at >= length) return true
    val next = codePointAt(at)
    if (isSpace(next) || next == '\''.code || next == '’'.code) return true
    if (next == '_'.code || next == '/'.code || next == '\\'.code || !next.isIn(marks)) return false
    val after = at + Character.charCount(next)
    if (after >= length) return true
    val follower = codePointAt(after)
    return !Character.isLetter(follower) && !follower.isIn(numbers)
}

private class Run(val at: Int, val length: Int)

private fun String.codeWithin(start: Int, end: Int): List<IntRange> {
    val runs = buildList {
        var at = start
        while (at < end) {
            if (this@codeWithin[at] != '`') {
                at++
                continue
            }
            val from = at
            while (at < end && this@codeWithin[at] == '`') at++
            add(Run(from, at - from))
        }
    }
    val last = runs.withIndex().associate { (index, run) -> run.length to index }
    return buildList {
        var index = 0
        while (index < runs.size) {
            val open = runs[index]
            if (last[open.length] != index) {
                do index++ while (runs[index].length != open.length)
                add(open.at until runs[index].at + open.length)
            }
            index++
        }
    }
}

private val quoteLine = Regex("^ {0,3}>")
private val fenceLine = Regex("^[ \t]*(`{3,}(?=[^`]*$)|~{3,})")
private val closingLine = Regex("^[ \t]*(`{3,}|~{3,})\\s*$")

/** The parts of a text that are code or a quote, in order. */
private fun String.silentParts(): List<IntRange> = buildList {
    val text = this@silentParts
    var fence: Run? = null
    var plainFrom = -1
    fun endPlain(at: Int) {
        if (plainFrom >= 0) addAll(text.codeWithin(plainFrom, at))
        plainFrom = -1
    }
    var at = 0
    while (at <= text.length) {
        val end = text.indexOf('\n', at).let { if (it < 0) text.length else it }
        val line = text.substring(at, end)
        val open = fence
        if (open != null) {
            val sign = closingLine.find(line)?.groupValues?.get(1)
            if (sign != null && sign[0] == text[open.at] && sign.length >= open.length) {
                add(open.at until end)
                fence = null
            }
        } else {
            val sign = fenceLine.find(line)?.groups?.get(1)
            val isQuote = quoteLine.containsMatchIn(line)
            if (sign != null || isQuote || line.isBlank()) endPlain(at)
            else if (plainFrom < 0) plainFrom = at
            if (sign != null) fence = Run(at + sign.range.first, sign.value.length)
            else if (isQuote) add(at until end)
        }
        at = end + 1
    }
    fence?.let { add(it.at until text.length) } ?: endPlain(text.length)
}

/**
 * Where the text has "@" with one of the [names]. In order, never overlapping, and where several
 * fit the longest. A name in code or in a quote is none.
 */
fun String.findNames(names: Collection<String>): List<NamePlace> {
    if ('@' !in this) return emptyList()
    val byStart =
        names
            .filter { it.isNotEmpty() }
            .distinct()
            .groupBy { it[0] }
            .mapValues { (_, some) -> some.sortedByDescending { it.length } }
    val silent by lazy { silentParts() }
    var passed = 0
    val found = mutableListOf<NamePlace>()
    var at = indexOf('@')
    while (at >= 0) {
        val name =
            if (at > 0 && !opens(this[at - 1])) null
            else
                getOrNull(at + 1)?.let(byStart::get)?.find {
                    startsWith(it, at + 1) && nameEndsAt(at + 1 + it.length)
                }
        var next = at + 1
        if (name != null) {
            while (passed < silent.size && silent[passed].last < at) passed++
            if (passed == silent.size || silent[passed].first > at) {
                next += name.length
                found += NamePlace(at, next, name)
            }
        }
        at = indexOf('@', next)
    }
    return found
}

/** Where a text names threads of a project, each place with the threads that its name fits. */
fun String.findThreads(all: List<NameableThread>): List<FoundThreads> {
    if ('@' !in this) return emptyList()
    val names = mutableMapOf<String, MutableList<NameableThread>>()
    for (thread in all) for (name in listOf(thread.title, thread.nameWithId)) names
        .getOrPut(name) { mutableListOf() }
        .add(thread)
    return findNames(names.keys).map { FoundThreads(it, names.getValue(it.name)) }
}
